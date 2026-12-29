// Taken from tc-translate (05d3e85, interop/mistseed/gateway/gateway.js); only the imports differ.
// A stand-in for the mistl MCP gateway, written from mistlib-mcp's provider-runtime-v1 spec.
// It has the gateway's half of pairing, reconnect and the MCP client, and approves everything.
// It also listens in the AI room, so that a message in the wrong room would be seen.
import { definitionDigest, DEFINITION_DIGEST_META } from 'app:mistlib-mcp/mcp'
import {
  base64url, bindSession, canonicalBytes, decodeWire, DEFAULT_FRAME_LIMITS, encodeWire, FrameReassembler, generateStaticKeypair,
  MCP_VERSION, normalizePairingCode, pairResponder, parseJson, randomId, reconnectResponder, splitFrames, ticketSigningBytes,
  unbase64url, webCryptoBindingSigner,
} from 'app:mistlib-mcp/wire'
import { didKeyFromEd25519PublicKey } from 'app:mistseed/identity/core'
import { acquireRoom, configureNode, currentNodeId, ensureNode, subscribeRoom } from 'app:mistseed/node'

configureNode({ app: 'mcp-gateway-stand-in' })
const node = await ensureNode()
const keys = await crypto.subtle.generateKey({ name: 'Ed25519' }, false, ['sign', 'verify'])
const did = didKeyFromEd25519PublicKey(new Uint8Array(await crypto.subtle.exportKey('raw', keys.publicKey)))
const signer = webCryptoBindingSigner(did, keys.privateKey)
const localStatic = await generateStaticKeypair()
const instance = randomId(), bootNonce = randomId(), permanentRoom = `mcp-v1-${randomId()}`
const limits = { ...DEFAULT_FRAME_LIMITS }
const hello = encodeWire({ v: 1, type: 'mcp.hello', gatewayDid: did, instance, bootNonce, mcpVersions: [MCP_VERSION], limits })

const rooms = {} // room -> { peers, seen: message kinds, events }
const sessions = new Map() // room|peer|sid -> session
const errors = []
let live // the authenticated MCP session

const seal = (session, type, body) => session.cipher.seal(canonicalBytes({ v: 1, type, sid: session.sid, body }))
const unseal = (session, type, data) => {
  const record = parseJson(session.cipher.open(data))
  if (record.type !== type || record.sid !== session.sid) throw new Error('control record of another exchange')
  return record.body
}
const send = (session, message) => node.sendMessage(session.peer, encodeWire({ v: 1, sid: session.sid, ...message }), 0, session.room)
const sendData = (session, type, bytes) => send(session, { type, data: base64url(bytes) })

const rpcs = new Map()
let nextId = 0
function rpc(session, method, params) {
  const id = ++nextId
  const answer = new Promise((resolve, reject) => rpcs.set(id, { resolve, reject }))
  frames(session, { jsonrpc: '2.0', id, method, params })
  return answer
}
function frames(session, message) {
  for (const frame of splitFrames(canonicalBytes(message), session.sid, session.cipher, limits)) send(session, frame)
}

async function handshake(session, hs, message) {
  hs.readMessage(message)
  sendData(session, session.pairing ? 'mcp.pair.proof' : 'mcp.auth.proof', hs.writeMessage())
}
async function bind(session, hs) {
  const result = hs.finish()
  session.cipher = result.cipher
  session.remoteStatic = result.remoteStatic
  session.binding = await bindSession(result, { signer })
}

async function receive(room, peer, message) {
  if (message.type === 'mcp.hello') return
  const key = `${room}|${peer}|${message.sid}`
  const data = message.type === 'mcp.frame' ? undefined : unbase64url(message.data)
  let session = sessions.get(key)
  const prologue = { roomId: room, initiatorNodeId: peer, responderNodeId: currentNodeId() }
  if (message.type === 'mcp.pair.challenge') {
    session = { room, peer, sid: message.sid, pairing: true }
    sessions.set(key, session)
    session.hs = await pairResponder({ code: rooms[room].code, localStatic, prologue })
    await handshake(session, session.hs, data)
  } else if (message.type === 'mcp.auth.challenge') {
    session = { room, peer, sid: message.sid }
    sessions.set(key, session)
    const hs = await reconnectResponder({ localStatic, prologue })
    await handshake(session, hs, data)
    await bind(session, hs)
  } else if (!session) {
    throw new Error(`${message.type} without a session`)
  } else if (message.type === 'mcp.pair.proof' && session.hs) {
    session.hs.readMessage(data)
    await bind(session, session.hs)
    session.hs = undefined
  } else if (message.type === 'mcp.pair.proof' || message.type === 'mcp.auth.proof') {
    session.remoteDid = (await session.binding.accept(data)).remoteDid
    sendData(session, message.type, session.binding.localBinding)
  } else if (message.type === 'mcp.pair.grant') {
    const { origin } = unseal(session, message.type, data)
    if (origin !== location.origin) throw new Error(`pairing of ${origin}`)
    const now = Math.floor(Date.now() / 1000)
    const ticket = { id: randomId(), iss: did, aud: session.remoteDid, origin, instance, epoch: 1, nbf: now - 60, exp: now + 3600,
      actions: ['register'], nk: base64url(session.remoteStatic) }
    ticket.sig = base64url(new Uint8Array(await signer.sign(ticketSigningBytes(ticket))))
    sendData(session, message.type, seal(session, message.type, { room: permanentRoom, ticket }))
  } else if (message.type === 'mcp.auth.grant') {
    const { ticket, namespace } = unseal(session, message.type, data)
    if (ticket.aud !== session.remoteDid || ticket.nk !== base64url(session.remoteStatic)) throw new Error('ticket of another provider')
    session.reassembler = new FrameReassembler(session.sid, session.cipher, undefined, limits)
    sendData(session, 'mcp.auth.accept', seal(session, 'mcp.auth.accept', { namespace, bootNonce, limits }))
    void (async () => {
      const { serverInfo } = await rpc(session, 'initialize', { protocolVersion: MCP_VERSION, capabilities: {}, clientInfo: { name: 'stand-in', version: '0' } })
      frames(session, { jsonrpc: '2.0', method: 'notifications/initialized' })
      session.tools = (await rpc(session, 'tools/list', {})).tools
      session.name = serverInfo.name
      live = session
    })().catch(error => errors.push(String(error)))
  } else if (message.type === 'mcp.frame') {
    const bytes = session.reassembler.accept(message)
    if (!bytes) return
    const { id, result, error } = parseJson(bytes)
    const waiting = rpcs.get(id)
    if (!waiting) return
    rpcs.delete(id)
    if (error) waiting.reject(new Error(error.message))
    else waiting.resolve(result)
  } else if (message.type === 'mcp.close') {
    unseal(session, message.type, data)
    sessions.delete(key)
    if (live === session) live = undefined
  }
}

async function enter(room, { code, mcp = true } = {}) {
  const state = rooms[room] = { code, mcp, peers: new Set(), seen: {}, events: [] }
  let queue = Promise.resolve()
  subscribeRoom(room, (event, from, payload) => {
    if (event === 2 || event === 3) {
      state.peers[event === 2 ? 'add' : 'delete'](from)
      state.events.push([event === 2 ? 'in' : 'out', from])
      if (event === 3 && live?.room === room && live.peer === from) live = undefined
      if (event === 2 && mcp) node.sendMessage(from, hello, 0, room)
    }
    if (event !== 0) return
    const bytes = payload instanceof Uint8Array ? payload.slice() : new Uint8Array(payload)
    let message
    try { message = decodeWire(bytes) } catch { /* not an MCP message */ }
    const kind = message ? 'mcp' : 'other'
    state.seen[kind] = (state.seen[kind] ?? 0) + 1
    if (message && mcp) queue = queue.then(() => receive(room, from, message)).catch(error => { errors.push(`${message.type}: ${error}`) })
  })
  await acquireRoom(room).ready
}
setInterval(() => {
  for (const [room, { mcp, peers }] of Object.entries(rooms)) if (mcp) for (const peer of peers) node.sendMessage(peer, hello, 0, room)
}, 1000)
setInterval(() => { if (live) rpc(live, 'ping', {}).catch(() => {}) }, 5000)

await enter(permanentRoom)
globalThis.gateway = {
  permanentRoom,
  /** Opens the room of a one-time code; the same rule as mistlib-mcp's pairingRoom(). */
  async offer(code) {
    const hash = new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(`mist-mcp/v1/pair-room|${normalizePairingCode(code)}`)))
    await enter(`mcp-pair-v1-${[...hash].map(byte => byte.toString(16).padStart(2, '0')).join('').slice(0, 32)}`, { code })
  },
  listen: room => enter(room, { mcp: false }),
  session: () => live && { sid: live.sid, peer: live.peer, name: live.name, tools: live.tools.map(tool => tool.name) },
  async call(name, args) {
    const { name: listed, ...definition } = live.tools.find(tool => tool.name === name)
    const digest = definitionDigest(listed, definition)
    const result = await rpc(live, 'tools/call', { name, arguments: args, _meta: { [DEFINITION_DIGEST_META]: digest } })
    if (result.isError) throw new Error(JSON.stringify(result.content))
    return result.structuredContent ?? JSON.parse(result.content[0].text)
  },
  inRoom: (room, peer) => rooms[room].peers.has(peer),
  report: () => ({ errors, rooms: Object.fromEntries(Object.entries(rooms).map(([room, { mcp, seen }]) => [room, { mcp, seen }])) }),
}
