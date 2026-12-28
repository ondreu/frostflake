export type ArtifactDomTextNode = {
  id: string;
  tag: "#text";
  attrs: Record<string, string>;
  text: string;
};

export type ArtifactDomElementNode = {
  id: string;
  tag: string;
  attrs: Record<string, string>;
  text?: string;
  children: ArtifactDomNode[];
};

export type ArtifactDomNode = ArtifactDomTextNode | ArtifactDomElementNode;

export type ArtifactRuntimeEvent = {
  type: string;
  targetId: string;
  eventId: string;
  gesture: boolean;
  /** A test press: the calls of its handler are named, but nobody pressed. */
  trial?: boolean;
  value?: string;
  key?: string;
  checked?: boolean;
  shiftKey?: boolean;
  repeat?: boolean;
  x?: number;
  y?: number;
};

export type ArtifactVmRequest = {
  id: number;
  method: string;
  args: unknown[];
  gesture: boolean;
  eventId: string | null;
};
