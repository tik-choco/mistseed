// The commands that the checks here record. Each is run by `sh` exactly as it is recorded, so a record cannot differ from what ran.

const literal = text => /^[\w@%+=:,./-]*$/.test(text) ? text : `'${text.replaceAll("'", "'\\''")}'`;

/**
 * One line for a POSIX shell, with the directory and the added variables.
 * `places` maps variables to directories, most specific first: `{ WORK: "/tmp/x" }` turns `/tmp/x/app` into `"$WORK"/app`.
 */
export function commandLine(args, { cwd, env = {}, places = {} }) {
  const word = (text, names = Object.keys(places)) => {
    const [name, ...rest] = names;
    return name ? text.split(places[name]).map(part => word(part, rest)).join(`"$${name}"`) : literal(text);
  };
  const assignments = Object.entries(env).map(([name, value]) => `${name}=${word(value)}`);
  return `cd ${word(cwd)} && ${[...assignments, ...args.map(arg => word(arg) || "''")].join(" ")}`;
}
