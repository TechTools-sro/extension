import { startWorker } from './lib/tracker.js';
import { connectCloud } from './lib/cloud-session.js';

startWorker(chrome);
connectCloud(chrome).sweep();
