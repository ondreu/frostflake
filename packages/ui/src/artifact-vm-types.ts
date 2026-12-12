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
  value?: string;
  key?: string;
  checked?: boolean;
};

export type ArtifactVmRequest = {
  id: number;
  method: string;
  args: unknown[];
  gesture: boolean;
  eventId: string | null;
};
