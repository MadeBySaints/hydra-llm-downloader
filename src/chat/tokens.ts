/** Rough token estimates shared by the context budget and the UI preview. */

export function estimateTokens(text: string): number {
  if (!text) return 0;
  return Math.max(1, Math.ceil(text.length / 4));
}

export interface TokenMessage {
  content: string;
  error?: boolean;
}

/** Estimate tokens for chat messages. Error notices are not sent to the model. */
export function estimateChatTokens(messages: TokenMessage[]): number {
  let total = 0;
  for (const message of messages) {
    if (message.error === true) continue;
    total += estimateTokens(message.content);
  }
  return total;
}
