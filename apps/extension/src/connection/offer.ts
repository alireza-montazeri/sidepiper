import type { Health } from '@sidepiper/protocol';

/** What a server lets the user choose. One from before Task 20 names only its models, and takes nothing else. */
export type Offer = Pick<Health, 'models' | 'otherModels' | 'efforts' | 'autoMode'>;

/** Until the server has said. */
export const NOTHING_OFFERED: Offer = { models: [] };
