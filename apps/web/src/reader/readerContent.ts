import type {
  ProjectId,
  ReaderContentRef,
  ReaderReportRef,
  ScopedThreadRef,
} from "@t3tools/contracts";
import type { ComposerThreadTarget } from "../composerDraftStore";

export interface ReaderWorkspace {
  readonly threadRef: ScopedThreadRef;
  readonly projectId: ProjectId;
  readonly workspaceRoot: string;
  readonly draftTarget: ComposerThreadTarget;
}

export interface ReaderNavigationProps {
  readonly workspace: ReaderWorkspace;
  readonly maximized: boolean;
  readonly open: (content: ReaderContentRef) => void;
}

export interface ReaderReportProps {
  readonly workspace: ReaderWorkspace;
  readonly content: ReaderReportRef;
  readonly open: (content: ReaderContentRef) => void;
}
