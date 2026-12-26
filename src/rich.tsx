import { Fragment, type ReactNode } from "react";
import { t } from "./words";

/** Between two plain texts side by side, for a screen reader alone: it reads them as one word else ("Beginner120 BPM"), and drops a text that is only a space. */
export const COMMA = <i className="kd-unseen">, </i>;

/** A text with a key or something else drawn in it: `{button}` in it is where that goes (`key_` for `{key}`: React keeps `key` for itself). */
export function Rich({ text, ...parts }: { text: string } & Record<string, ReactNode>) {
  return <>{t(text).split(/(\{\w+\})/).map((p, i) => <Fragment key={i}>{p.startsWith("{") ? parts[p.slice(1, -1)] ?? parts[p.slice(1, -1) + "_"] : p}</Fragment>)}</>;
}
