import { lazy, useState, type ComponentType } from "react";

/**
 * A part of the app with a chunk of its own, which can be fetched ahead (`load`). Once it is here it is drawn at once:
 * `lazy` alone still shows "loading" for a moment, and React keeps anything it has shown so for 300 ms.
 */
export function loadedAhead<Props extends object>(fetchPart: () => Promise<{ default: ComponentType<Props> }>) {
  let here: ComponentType<Props> | undefined;
  const load = async () => {
    const part = await fetchPart();
    here = part.default;
    return part;
  };
  const Later = lazy(load) as unknown as ComponentType<Props>;
  // The one chosen first stays: another would be a new component, and would lose what it holds.
  const Part = (props: Props) => {
    const [Chosen] = useState<ComponentType<Props>>(() => here ?? Later);
    return <Chosen {...props} />;
  };
  return { Part, load };
}
