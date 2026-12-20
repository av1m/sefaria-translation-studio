export const MAX_COMMENTARY_DEPTH = 8;
export const MAX_COMMENTARY_WORKS = 50;

export type CommentaryText = string | CommentaryText[];

export interface CommentaryVersion {
  language: string;
  text: CommentaryText;
  versionTitle?: string | (string | null)[];
  license?: string | (string | null)[];
}

export interface CommentaryLinkedRef {
  fromRef: string;
  ref: string;
  anchorRefExpanded: string[];
  linkType: "commentary";
  category: string;
  indexTitle: string;
}

export type CommentaryEvent =
  | ({ type: "link" } & CommentaryLinkedRef)
  | {
      type: "commentary";
      ref: string;
      indexTitle: string;
      versions: CommentaryVersion[];
    }
  | {
      type: "warning";
      ref: string;
      operation: "links" | "text" | "limit";
      message: string;
    }
  | {
      type: "progress";
      processed: number;
      queued: number;
      completedRoot?: string;
    }
  | {
      type: "done";
      complete: boolean;
      commentaryCount: number;
      linkCount: number;
      warningCount: number;
    };
