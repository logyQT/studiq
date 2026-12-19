/** Who a content item is visible to: its creator only, or the selected groups. */
export type ShareVisibility = 'personal' | 'group';

export type ShareKind = 'deck' | 'topic' | 'bank';

/** The fields the share flow reads from a deck, topic or question bank. */
export interface ShareableContent {
  id: string;
  name: string;
  visibility?: ShareVisibility;
  groupIds?: string[];
}
