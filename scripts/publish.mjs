import { spawnSync } from 'node:child_process'
import { readFileSync, writeFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = fileURLToPath(new URL('../', import.meta.url))
const packageName = '@tik-choco/mistseed'
const skill = 'skills/mistseed/SKILL.md'
const versionDocs = ['README.md', 'README.ja.md', 'README.zh.md', 'llms.txt', skill]
const releaseFiles = ['package.json', 'package-lock.json', ...versionDocs]
const bumps = ['minor', 'patch', 'major']
const flags = ['--push', '--allow-changes', '--dry-run']
const usage = `Usage: just publish [command]
  status (default)
  beta [minor|patch|major] [--push] [--allow-changes] [--dry-run]
  stable [patch|minor|major] [--push] [--allow-changes] [--dry-run]
  help | -h | --help

Run releases on develop. The default bump is minor for beta and patch for stable.
An unpublished version already on develop is reused if it matches the requested channel.
Otherwise, an existing beta is incremented or promoted regardless of the bump argument.
Version bumps are committed and pushed to develop. With --push, guru merges
develop into main and pushes main to trigger npm staging in CI.
--allow-changes permits unrelated unstaged changes with clean release files.
--dry-run previews the version and commands offline, including registry-dependent paths.`

function parseVersion(version) {
  const match = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-beta\.(0|[1-9]\d*))?$/.exec(version)
  if (!match || match[0] !== version) return null
  const base = match.slice(1, 4).map(Number)
  if (!base.every(Number.isSafeInteger)) return null
  return { base, beta: match[4] === undefined ? null : BigInt(match[4]) }
}

export function nextVersion(version, command, bump, published = true) {
  const parsed = parseVersion(version)
  if (!parsed) throw new Error(`unsupported version: ${version}`)
  if (command !== 'beta' && command !== 'stable') throw new Error(`unknown release command: ${command}`)
  if (bump !== undefined && !bumps.includes(bump)) throw new Error(`unknown bump: ${bump}`)

  const { base, beta } = parsed
  if (!published && version !== '0.0.0' && (beta !== null) === (command === 'beta')) return version
  if (beta !== null) {
    if (command === 'beta') return `${base.join('.')}-beta.${beta + 1n}`
    if (base.join('.') === '0.0.0') throw new Error('0.0.0 is a development placeholder')
    return base.join('.')
  }

  const index = ['major', 'minor', 'patch'].indexOf(bump ?? (command === 'beta' ? 'minor' : 'patch'))
  const target = base.map((part, i) => i < index ? part : i === index ? part + 1 : 0)
  if (!target.every(Number.isSafeInteger)) throw new Error(`version bump exceeds npm's numeric range: ${version}`)
  return `${target.join('.')}${command === 'beta' ? '-beta.1' : ''}`
}

function commandText(command, args) {
  return [command, ...args.map(arg => /\s/.test(arg) ? JSON.stringify(arg) : arg)].join(' ')
}

function run(command, args, options = {}) {
  const settings = { cwd: root, encoding: 'utf8', windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'], ...options }
  if (process.platform === 'win32' && command === 'npm') {
    // npm is a .cmd shim on Windows. Its arguments are fixed tokens and a validated version.
    return spawnSync(['npm.cmd', ...args].join(' '), { ...settings, shell: true })
  }
  return spawnSync(command, args, settings)
}

function failure(command, args, result) {
  const detail = result.error?.message || result.stderr?.trim().split(/\r?\n/)[0] || result.signal || `exit ${result.status}`
  return new Error(`${commandText(command, args)} failed (${detail})`)
}

function git(...args) {
  const result = run('git', ['--no-optional-locks', ...args])
  if (result.status !== 0) throw failure('git', args, result)
  return result.stdout.trimEnd()
}

function originRefs() {
  const args = ['ls-remote', 'origin', 'refs/heads/develop', 'refs/heads/main', 'refs/tags/v*']
  const result = run('git', args, { timeout: 15000 })
  if (result.status !== 0) throw failure('git', args, result)
  return new Map(result.stdout.trim().split(/\r?\n/).filter(Boolean).map(line => {
    const [hash, ref] = line.split('\t')
    return [ref, hash]
  }))
}

async function npmMetadata(version) {
  const path = packageName.replace('/', '%2f') + (version ? `/${version}` : '')
  let response
  try {
    response = await fetch(`https://registry.npmjs.org/${path}`, { signal: AbortSignal.timeout(10000) })
  } catch (error) {
    throw new Error(`npm registry lookup failed (${error.cause?.code ?? error.message})`)
  }
  if (response.status === 404) return null
  if (!response.ok) throw new Error(`npm registry returned HTTP ${response.status} for ${path}`)
  return response.json()
}

async function isPublished(version) {
  return (await npmMetadata(version)) !== null
}

function latestTag(tags) {
  const versions = tags.map(tag => ({ tag, version: parseVersion(tag.slice(1)) }))
    .filter(({ version }) => version)
  versions.sort((a, b) => {
    for (const [i, part] of a.version.base.entries()) {
      if (part !== b.version.base[i]) return part < b.version.base[i] ? -1 : 1
    }
    const left = a.version.beta
    const right = b.version.beta
    if (left === right) return 0
    return right === null || (left !== null && left < right) ? -1 : 1
  })
  return versions.at(-1)?.tag ?? 'none'
}

async function showStatus(version) {
  const line = (label, value) => console.log(`${label.padEnd(26)}${value}`)
  const optional = (label, read) => {
    try { line(label, read()) }
    catch (error) { line(label, `unavailable (${error.message})`) }
  }
  const difference = (main, develop) => {
    const [mainOnly, developOnly] = git('rev-list', '--left-right', '--count', `${main}...${develop}`).split(/\s+/)
    return `${developOnly} develop-only, ${mainOnly} main-only commits`
  }

  line('branch', `${git('branch', '--show-current') || '(detached HEAD)'} @ ${git('rev-parse', '--short', 'HEAD')}`)
  line('working tree', git('status', '--porcelain') ? 'dirty' : 'clean')
  line('package.json', version)
  let published
  try {
    const metadata = await npmMetadata()
    published = Boolean(metadata?.versions?.[version])
    const tags = Object.entries(metadata?.['dist-tags'] ?? {}).map(([tag, value]) => `${tag}=${value}`).join(', ')
    line('npm dist-tags', tags || (metadata ? 'none' : 'unpublished'))
  } catch (error) {
    line('npm dist-tags', `unavailable (${error.message})`)
  }
  line('version on npm', published === undefined ? 'unavailable' : published ? 'published' : 'unpublished')
  line('latest local tag', latestTag(git('tag', '--list', 'v*').split(/\r?\n/).filter(Boolean)))
  let remote
  optional('latest origin tag', () => {
    remote = originRefs()
    return latestTag([...remote.keys()].filter(ref => ref.startsWith('refs/tags/v')).map(ref => ref.slice('refs/tags/'.length)))
  })
  optional('develop vs main (local)', () => difference('refs/heads/main', 'refs/heads/develop'))
  const main = remote?.get('refs/heads/main')
  const develop = remote?.get('refs/heads/develop')
  if (main && develop) {
    optional('develop vs main (origin)', () => difference(main, develop))
    line('origin/develop vs HEAD', develop === git('rev-parse', 'HEAD') ? 'in sync' : 'different')
  } else {
    optional('develop vs main (cached)', () => difference('refs/remotes/origin/main', 'refs/remotes/origin/develop'))
  }
  for (const command of ['beta', 'stable']) {
    optional(`next ${command}`, () => {
      const target = nextVersion(version, command, undefined, published)
      if (published === undefined && nextVersion(version, command, undefined, false) === version) {
        return `${version} if unpublished, ${target} otherwise`
      }
      return target
    })
  }
}

const checks = ['just', 'check']

function releaseCommands(target, bumpVersion, push) {
  const update = ['npm', 'version', target, '--no-git-tag-version']
  const finish = [
    ...(bumpVersion ? [
      ['git', 'add', '--', ...releaseFiles],
      ['guru', 's', '-y', '--staged', `chore: release ${target}`],
    ] : []),
    ...(push ? [['guru', 'merge', 'main']] : []),
  ]
  return { update, finish }
}

function execute([command, ...args]) {
  console.log(`$ ${commandText(command, args)}`)
  const result = run(command, args, { stdio: 'inherit' })
  if (result.status !== 0) throw failure(command, args, result)
}

function checkWorkingTree(allowChanges) {
  if (git('branch', '--show-current') !== 'develop') throw new Error('releases require the develop branch')
  if (!git('status', '--porcelain')) return
  if (!allowChanges) throw new Error('working tree is dirty; commit or stash changes, or use --allow-changes')
  if (git('diff', '--cached', '--name-only')) throw new Error('unstage existing changes before using --allow-changes')
  if (git('status', '--porcelain', '--', ...releaseFiles)) throw new Error('release files must be clean')
}

function readJson(file) {
  return JSON.parse(readFileSync(resolve(root, file), 'utf8'))
}

function preview(version, command, bump, push) {
  const show = target => {
    const bumpVersion = target !== version
    const { update, finish } = releaseCommands(target, bumpVersion, push)
    console.log(`Dry run: ${version} -> ${target}`)
    if (bumpVersion) {
      const [program, ...args] = update
      console.log(`$ ${commandText(program, args)}`)
      console.log(`Update pinned version in ${versionDocs.join(', ')}.`)
    }
    for (const [program, ...args] of [checks, ...finish]) console.log(`$ ${commandText(program, args)}`)
  }
  if (nextVersion(version, command, bump, false) === version) {
    console.log(`If ${version} is unpublished, CI handles staging once it is on main.`)
    console.log('The following commands apply if it still needs to go to main.')
    show(version)
    console.log(`If ${version} is already published, prepare a new version.`)
  }
  show(nextVersion(version, command, bump))
}

async function release(version, command, bump, options) {
  const push = options.has('--push')
  if (options.has('--dry-run')) return preview(version, command, bump, push)
  const allowChanges = options.has('--allow-changes')
  checkWorkingTree(allowChanges)
  const head = git('rev-parse', 'HEAD')
  const remote = originRefs()
  if (remote.get('refs/heads/develop') !== head) throw new Error('develop must match origin/develop before releasing')

  let target = nextVersion(version, command, bump, false)
  if (target === version && await isPublished(version)) target = nextVersion(version, command, bump)
  const bumpVersion = target !== version
  if (!bumpVersion) {
    const main = remote.get('refs/heads/main')
    if (!main) throw new Error('origin/main is missing')
    if (JSON.parse(git('show', `${main}:package.json`)).version === target) {
      console.log(`${target} is already on main. Check the release workflow and npm Staged Packages.`)
      return
    }
  }
  const tag = `v${target}`
  if (remote.has(`refs/tags/${tag}`) || git('tag', '--list', tag)) throw new Error(`tag ${tag} already exists`)
  if (bumpVersion && await isPublished(target)) throw new Error(`${packageName}@${target} is already on npm`)
  // Recheck after the network requests before making any changes.
  checkWorkingTree(allowChanges)
  if (git('rev-parse', 'HEAD') !== head) throw new Error('HEAD changed during release checks; run the command again')

  const { update, finish } = releaseCommands(target, bumpVersion, push)
  const files = bumpVersion ? releaseFiles.map(file => resolve(root, file)) : []
  const originals = files.map(file => readFileSync(file))
  try {
    if (bumpVersion) {
      execute(update)
      for (const file of versionDocs) {
        const path = resolve(root, file)
        let docs = readFileSync(path, 'utf8').replaceAll(`${packageName}@${version}`, `${packageName}@${target}`)
        if (file === skill) docs = docs.replace(`Version facts for mistseed ${version}.`, `Version facts for mistseed ${target}.`)
        writeFileSync(path, docs)
      }
    }
    execute(checks)
    const lock = readJson('package-lock.json')
    if (readJson('package.json').version !== target || lock.version !== target || lock.packages?.['']?.version !== target) {
      throw new Error(`package.json and package-lock.json must both declare ${target}`)
    }
  } catch (error) {
    if (!bumpVersion) throw error
    files.forEach((file, index) => writeFileSync(file, originals[index]))
    throw new Error(`${error.message}; restored release files`)
  }

  if (git('branch', '--show-current') !== 'develop' || git('rev-parse', 'HEAD') !== head || git('diff', '--cached', '--name-only')) {
    throw new Error('branch, HEAD, or staged files changed during validation; review the working tree before continuing')
  }
  if (!bumpVersion) checkWorkingTree(allowChanges)
  for (const command of finish) execute(command)
  if (push) {
    console.log(`Pushed ${target} to main. The release workflow stages it on npm with dist-tag ${target.includes('-') ? 'next' : 'latest'}.`)
  } else {
    const prepared = bumpVersion ? `Pushed ${target} to develop.` : `${target} is already on develop.`
    console.log(`${prepared} Run \`just publish ${command} --push\` from develop to start npm staging.`)
  }
  console.log('After CI stages the package, approve it on npmjs.com under Staged Packages or run `npm stage approve <id>`.')
}

async function main(args) {
  const [command = 'status', ...rest] = args
  if (['help', '-h', '--help'].includes(command) && rest.length === 0) {
    console.log(usage)
    return
  }
  if (!['status', 'beta', 'stable'].includes(command)) throw new Error(`unknown command: ${command}. See --help.`)

  let bump
  const options = new Set()
  for (const arg of rest) {
    if (command !== 'status' && bumps.includes(arg) && !bump) bump = arg
    else if (command !== 'status' && flags.includes(arg) && !options.has(arg)) options.add(arg)
    else throw new Error(`unexpected argument: ${arg}. See --help.`)
  }
  const { version } = readJson('package.json')
  if (command === 'status') return showStatus(version)
  return release(version, command, bump, options)
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main(process.argv.slice(2)).catch(error => {
    console.error(`error: ${error.message}`)
    process.exitCode = 1
  })
}
