import type { ReactElement } from "react";
import type { PreviewContract } from "./catalog.mjs";

export function Bound(props: {
  name: string;
  contract: PreviewContract;
  data: unknown;
  onAction: (message: string) => void;
  surface?: "conversation" | "sidebar" | "canvas";
  onOpenSidebar?: () => void;
  onOpenWebSource?: (url: string) => void | Promise<void>;
}): ReactElement;
