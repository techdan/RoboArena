"use client";

import { Component, type ErrorInfo, type ReactNode } from "react";

interface MatchSectionBoundaryProps {
  readonly children: ReactNode;
  readonly section: "planner" | "movie";
  /** A new key means a new state to show, so the section gets another chance. */
  readonly resetKey: string;
  /** Shown in place of a section that crashed. */
  readonly fallback: ReactNode;
}

interface MatchSectionBoundaryState {
  readonly crashed: boolean;
}

/** Keeps a renderer/planner failure from replacing the entire authenticated match shell. */
export class MatchSectionBoundary extends Component<
  MatchSectionBoundaryProps,
  MatchSectionBoundaryState
> {
  override state: MatchSectionBoundaryState = { crashed: false };

  static getDerivedStateFromError(): MatchSectionBoundaryState {
    return { crashed: true };
  }

  override componentDidCatch(error: unknown, info: ErrorInfo): void {
    console.error(`RoboArena ${this.props.section} crashed:`, error, info.componentStack);
  }

  override componentDidUpdate(previous: MatchSectionBoundaryProps): void {
    if (previous.resetKey !== this.props.resetKey && this.state.crashed) {
      this.setState({ crashed: false });
    }
  }

  override render(): ReactNode {
    return this.state.crashed ? this.props.fallback : this.props.children;
  }
}
