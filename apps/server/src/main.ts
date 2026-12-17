import { PROTOCOL_VERSION } from '@sidepiper/protocol';
// Both programs share one version. It lives in the extension's manifest because VS Code needs it there.
import { version } from '../../extension/package.json';

console.log(`SidePiper server ${version} (protocol ${PROTOCOL_VERSION})`);
