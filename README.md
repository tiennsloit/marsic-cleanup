# Marsic Cleanup

A Mac app that finds what fills a developer's disk (Xcode, caches, `node_modules`, old installers,
simulators, Docker), shows each item with a checkbox and permanently deletes the ones you tick.
Checking never deletes anything.

Download the signed app from [Releases](https://github.com/tiennsloit/marsic-cleanup/releases) (Apple Silicon).

## Development

    npm install                         # first time only
    npm run dev                         # start it from this folder
    npm test
    npm version patch && npm run dist   # new version as dist/Marsic-Cleanup-VERSION-arm64.dmg

`dist` signs the app and has Apple notarize it with the keychain profile `gonext-notary`
(`npm run dist:unsigned` skips both).

`cleaner.js` decides what is offered and how it is deleted. It leaves alone: anything tracked by git, links,
running containers, and the newest version of your own installers. Sizes are estimates,
because macOS shares identical files between folders; the free space shown afterwards is measured.
