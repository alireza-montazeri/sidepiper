/**
 * Everything the extension and the panel say to each other. Both sides check what arrives with these schemas.
 *
 * The panel is built for a browser, so this file can't import anything from Node.js or VS Code.
 */
import * as z from 'zod';

/**
 * All that the panel needs to draw itself. VS Code throws the panel away whenever it is hidden or moved, so anything
 * that must survive that belongs here. A new part of the panel gets its own field.
 */
export const PanelStateSchema = z.object({
  /** The folder open in VS Code, or null if there is none. */
  projectName: z.string().nullable(),
});

/** From the extension to the panel. */
export const ExtensionMessageSchema = z.discriminatedUnion('type', [
  z.object({ type: z.literal('state'), state: PanelStateSchema }),
]);

/** From the panel to the extension. */
export const PanelMessageSchema = z.discriminatedUnion('type', [
  /** Sent each time the panel starts. The answer is the whole state. */
  z.object({ type: z.literal('ready') }),
]);

export type PanelState = z.infer<typeof PanelStateSchema>;
export type ExtensionMessage = z.infer<typeof ExtensionMessageSchema>;
export type PanelMessage = z.infer<typeof PanelMessageSchema>;
