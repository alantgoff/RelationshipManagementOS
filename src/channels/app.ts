import type { ChannelAdapter } from "./types";

/**
 * The app itself as a channel (spec 0010 section 1). Its messages come from
 * the Assistant page and its replies are read there, straight from the
 * message log, so there is nothing to receive or deliver.
 */
export const appChannel: ChannelAdapter = {
  name: "app",
  maxMessageChars: Infinity,
  verify: () => false,
  parseInbound: () => null,
  sendText: async () => ({}),
};
