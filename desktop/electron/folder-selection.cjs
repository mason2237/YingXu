// Only the native picker and Electron's File-to-path bridge can supply these paths.
const path = require('node:path');
const {randomUUID} = require('node:crypto');
const MAX_FOLDERS = 128;

function folderFrames(frame, paths) {
  if (!Array.isArray(paths) || !paths.length || paths.length > MAX_FOLDERS) throw Error('FOLDER_COUNT');
  const parts = [];
  let batch = [], size = 0;
  for (const folder of paths) {
    if (typeof folder !== 'string' || !path.isAbsolute(folder) || folder.includes('\0')) throw Error('INVALID_FOLDER');
    const bytes = Buffer.byteLength(JSON.stringify(folder)) + 1;
    // Leave room for the request/session IDs and the 8 KiB protocol envelope.
    if (bytes > 6144) throw Error('FOLDER_LENGTH');
    if (size + bytes > 6800) { parts.push(batch); batch = []; size = 0; }
    batch.push(folder);
    size += bytes;
  }
  if (!parts.length) return [{...frame, paths: batch}];
  parts.push(batch);
  if (parts.length > 32) throw Error('FOLDER_LENGTH');
  // The host will accept only a complete sequence and commit it in one go.
  const selectionId = randomUUID();
  return [...parts.map((paths, index) => ({type: 'folder.part', selectionId, index, paths})),
    {...frame, selectionId, folderCount: paths.length}];
}

module.exports = {folderFrames, MAX_FOLDERS};
