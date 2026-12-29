// The apps that depend on mistseed, each at one fixed commit of its develop branch.
// `private: true` means the repository is not public: only counts and hashes of its logs are recorded.
// `room` names the check in rooms.mjs, or gives a command of the app's own, with the number of tests it must run.
const app = (name, commit, rest) => ({ name, repository: `https://github.com/${rest.owner ?? "tik-choco"}/${name}.git`, commit, ...rest });

export const APPS = [
  app("gdm-web-world", "8f03d76f39839e3f417445f42797a562505d9b03", { owner: "metaverse-gdm", base: "/worlds/", room: "gdm" }),
  app("tc-books", "e51835e15564b7e531a48e6ad1888fecacb5ab30", { room: "books" }),
  app("tc-chat", "dd13fa415c8a2b82779040dcfd9ec180cae3556a", { room: "chat" }),
  app("tc-guild", "8dea94d9e69f8a6db54a67bc161a9a1b7d79372d", { room: "guild" }),
  app("tc-home", "47619f360cc25e601eedb36d1cfa881242318ca6", { room: ["node", "scripts/room-check.mjs"] }),
  app("tc-jukebox", "7fb0c0703b7c7acad4f343e08c267047bd9d5b7d", { room: "jukebox" }),
  app("tc-lingo", "47ec1a167ea53c2069f7d789c7db1303dcb85bb9", { room: ["npm", "run", "test:did-sync"], roomTests: 6 }),
  app("tc-linkai", "c2b4ca118a70ee9bb86ab0d0a28caf6921f358f0", { private: true, room: "linkai" }),
  app("tc-livetail", "2ba387a181f656f1e5e7a1b5803f5162f75b7ab6", { base: "/tc-livetail/", room: "livetail" }),
  app("tc-meeting", "a82d1ded2f553fb36f45123e2f0232b377bf776f", { room: "meeting" }),
  app("tc-mistllm", "c89b0adbadd6f79925bb8c837b22fda6b49d0820", { owner: "tik-choco-lab", private: true, room: "mistllm" }),
  app("tc-music", "3d1a94c76f62bffc38f36d36927f82b364f2872a", { room: "music" }),
  app("tc-news", "e0a48cae07af68e6b79bf1a7f9110058aa6e3fd9", { room: "news" }),
  // Its browser is the headless shell: the full Chromium cannot open its socket below a long temporary path.
  app("tc-presenter", "1429edc84ffddf51c812c963d87c1cceead826b5", { browserEnv: "TC_PRESENTER_BROWSER",
    room: ["node", "--test", "--test-name-pattern=follows|takes over", "scripts/e2e.mjs"], roomTests: 3 }),
  app("tc-streaming", "18ecdd919b51679a9bf0731c40d59921e300cd66", { private: true, room: "streaming" }),
  app("tc-town", "e274a0ee0c596273a6fde251af42cbfba6307b69", { room: "town" }),
  app("tc-vrm-viewer", "fdb922ddb480f212cfdc49b3bd47ab5c3356c8b2", { room: "vrmViewer" }),
  app("tc-vrsns", "8f042f273126ad29a184e52e4cf9df3a28159bda", { private: true, workspace: "vrsns", room: ["npm", "run", "test:browser"] }),
  app("tc-web-p2p", "8db376cfdc19adf5429756e67a5be7b76d173c86", { private: true, room: "webP2p" }),
];
