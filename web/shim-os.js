// Stand-in for node:os (only homedir, used to find the game's log folder).
import { hostEnv } from './host.js';

const homedir = () => hostEnv().home;
export default { homedir };
export { homedir };
