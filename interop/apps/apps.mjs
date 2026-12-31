// The apps that depend on mistseed, each at one fixed commit of its develop branch.
// `private: true` means the repository is not public: only counts and hashes of its logs are recorded.
// `room` names the check in rooms.mjs, or gives a command of the app's own, with the number of tests it must run.
const app = (name, commit, rest) => ({ name, repository: `https://github.com/${rest.owner ?? "tik-choco"}/${name}.git`, commit, ...rest });

export const APPS = [
  app("gdm-web-world", "fe43c091e53bb1c4f1b9af98a5f85967754ad3e4", { owner: "metaverse-gdm", base: "/worlds/", room: "gdm" }),
  app("tc-books", "e51835e15564b7e531a48e6ad1888fecacb5ab30", { room: "books" }),
  app("tc-chat", "b3db0b387c187dc16efc3f2ef16187ee5c7f5507", { room: "chat" }),
  app("tc-guild", "8dea94d9e69f8a6db54a67bc161a9a1b7d79372d", { room: "guild" }),
  app("tc-home", "833436f25fac494b379a29f185607071718c5b2b", { room: ["node", "scripts/room-check.mjs"] }),
  app("tc-jukebox", "7fb0c0703b7c7acad4f343e08c267047bd9d5b7d", { room: "jukebox" }),
  app("tc-lingo", "47ec1a167ea53c2069f7d789c7db1303dcb85bb9", { room: ["npm", "run", "test:did-sync"], roomTests: 6 }),
  app("tc-linkai", "c33b447d6ebd50c2607de2a4c8d67fb9ea46abc1", { private: true, room: "linkai" }),
  app("tc-livetail", "b6f185e1464a6a121d3a8b08b309c4094893d6c7", { base: "/tc-livetail/", room: "livetail" }),
  app("tc-meeting", "a82d1ded2f553fb36f45123e2f0232b377bf776f", { room: "meeting" }),
  app("tc-mistllm", "c89b0adbadd6f79925bb8c837b22fda6b49d0820", { owner: "tik-choco-lab", private: true, room: "mistllm" }),
  app("tc-music", "3d1a94c76f62bffc38f36d36927f82b364f2872a", { room: "music" }),
  app("tc-news", "d5843487d7fd7455c77c2aac983aeba5b819dc72", { room: "news" }),
  app("tc-note", "1054375f4eff1765f1de0319811ceb55cc4de5a7", { room: "note" }),
  // Its browser is the headless shell: the full Chromium cannot open its socket below a long temporary path.
  app("tc-presenter", "09d7955a29e3e6f6ae2b5f6e8fd09cc0b9e2d7a6", { browserEnv: "TC_PRESENTER_BROWSER",
    room: ["node", "--test", "--test-name-pattern=follows|takes over", "scripts/e2e.mjs"], roomTests: 3 }),
  app("tc-streaming", "18ecdd919b51679a9bf0731c40d59921e300cd66", { private: true, room: "streaming" }),
  app("tc-town", "0127f76cf8bdba2837de93d8b5b74b8165edadea", { room: "town" }),
  app("tc-vrm-viewer", "fdb922ddb480f212cfdc49b3bd47ab5c3356c8b2", { room: "vrmViewer" }),
  app("tc-vrsns", "8f042f273126ad29a184e52e4cf9df3a28159bda", { private: true, workspace: "vrsns", room: ["npm", "run", "test:browser"] }),
  app("tc-web-p2p", "0738635fc50c8bd1fbac8ed69c246cc1cbac06d6", { private: true, room: "webP2p" }),
];
