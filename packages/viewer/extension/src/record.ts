// Injected right after Lakar Capture loads a page again, before the page's own scripts get far: what the page shows first
// is recorded from here. `content.js` finds the recording and takes it to the end.
import { begin } from './motion/capture';

begin();
