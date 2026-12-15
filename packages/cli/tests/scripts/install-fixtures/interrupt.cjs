// Loaded only by a disposable consumer subprocess. Exit once at a real destination rename.
const fs = require("node:fs");
const path = require("node:path");
const { syncBuiltinESMExports } = require("node:module");
const stop = (dest, when) => {
  if (path.resolve(String(dest)) === process.env.FACTORY_FIXTURE_DEST && when === process.env.FACTORY_FIXTURE_WHEN) {
    fs.writeFileSync(process.env.FACTORY_FIXTURE_MARK, when);
    process.exit(86);
  }
};
const sync = fs.renameSync;
fs.renameSync = function(src, dest) {
  stop(dest, "before"); sync(src, dest); stop(dest, "after");
};
const asyncRename = fs.promises.rename.bind(fs.promises);
fs.promises.rename = async function(src, dest) {
  stop(dest, "before"); await asyncRename(src, dest); stop(dest, "after");
};
const callback = fs.rename;
fs.rename = function(src, dest, cb) {
  stop(dest, "before");
  return callback(src, dest, err => { if (!err) stop(dest, "after"); cb(err); });
};
syncBuiltinESMExports();
