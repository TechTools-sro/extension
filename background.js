import { startWorker } from './lib/tracker.js';
import { connectCloud } from './lib/cloud-session.js';
import { cloudUploads } from './lib/cloud-uploads.js';
import { passWorker } from './lib/pass-worker.js';

startWorker(chrome);
passWorker(chrome);
const cloud = connectCloud(chrome, { uploader: cloudUploads });
// Files left in the upload queue by a worker that stopped are resumed on the same reservations.
cloud.sweep().then(() => cloud.uploads.run());
