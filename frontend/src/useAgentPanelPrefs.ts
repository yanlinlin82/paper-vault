import type { Dispatch, SetStateAction } from "react";
import { loadNumber } from "./appUtils";
import { useUiStatePref } from "./uiStatePrefs";

const AGENT_OPEN_KEY = "paper-vault:agentOpen";
const AGENT_WIDTH_KEY = "paper-vault:agentWidth";
const AGENT_HEIGHT_KEY = "paper-vault:agentHeight";
const AGENT_EXPANDED_KEY = "paper-vault:agentExpanded";
const AGENT_DOCK_KEY = "paper-vault:agentDock";

const DEFAULT_AGENT_WIDTH = 440;
const DEFAULT_AGENT_HEIGHT = 340;

export type AgentDock = "right" | "bottom";

export interface AgentPanelPrefs {
  agentOpen: boolean;
  setAgentOpen: Dispatch<SetStateAction<boolean>>;
  agentWidth: number;
  setAgentWidth: Dispatch<SetStateAction<number>>;
  agentHeight: number;
  setAgentHeight: Dispatch<SetStateAction<number>>;
  agentExpanded: boolean;
  setAgentExpanded: Dispatch<SetStateAction<boolean>>;
  agentDock: AgentDock;
  setAgentDock: Dispatch<SetStateAction<AgentDock>>;
}

function readBoolean(key: string): boolean {
  try {
    return localStorage.getItem(key) === "true";
  } catch {
    return false;
  }
}

function writeRaw(key: string, value: string): void {
  try {
    localStorage.setItem(key, value);
  } catch {
    /* ignore quota / disabled storage */
  }
}

function parseBoolean(raw: unknown): boolean | null {
  if (raw === true || raw === "true") return true;
  if (raw === false || raw === "false") return false;
  return null;
}

function parseNumber(raw: unknown): number | null {
  if (raw === null || raw === undefined) return null;
  const n = Number(raw);
  return Number.isFinite(n) ? n : null;
}

function parseDock(raw: unknown): AgentDock | null {
  return raw === "right" || raw === "bottom" ? raw : null;
}

/**
 * Agent panel preferences, persisted to Electron's UI state with localStorage
 * as the fallback so dev and packaged runs restore the same panel state.
 */
export function useAgentPanelPrefs(): AgentPanelPrefs {
  const [agentOpen, setAgentOpen] = useUiStatePref<boolean>({
    key: "agent-open",
    readLocal: () => readBoolean(AGENT_OPEN_KEY),
    writeLocal: (v) => writeRaw(AGENT_OPEN_KEY, String(v)),
    parse: parseBoolean,
  });

  const [agentWidth, setAgentWidth] = useUiStatePref<number>({
    key: "agent-width",
    readLocal: () => loadNumber(AGENT_WIDTH_KEY, DEFAULT_AGENT_WIDTH),
    writeLocal: (v) => writeRaw(AGENT_WIDTH_KEY, String(v)),
    parse: parseNumber,
  });

  const [agentHeight, setAgentHeight] = useUiStatePref<number>({
    key: "agent-height",
    readLocal: () => loadNumber(AGENT_HEIGHT_KEY, DEFAULT_AGENT_HEIGHT),
    writeLocal: (v) => writeRaw(AGENT_HEIGHT_KEY, String(v)),
    parse: parseNumber,
  });

  const [agentExpanded, setAgentExpanded] = useUiStatePref<boolean>({
    key: "agent-expanded",
    readLocal: () => readBoolean(AGENT_EXPANDED_KEY),
    writeLocal: (v) => writeRaw(AGENT_EXPANDED_KEY, String(v)),
    parse: parseBoolean,
  });

  const [agentDock, setAgentDock] = useUiStatePref<AgentDock>({
    key: "agent-dock",
    readLocal: () =>
      (() => {
        try {
          return localStorage.getItem(AGENT_DOCK_KEY) === "bottom"
            ? "bottom"
            : "right";
        } catch {
          return "right";
        }
      })(),
    writeLocal: (v) => writeRaw(AGENT_DOCK_KEY, v),
    parse: parseDock,
  });

  return {
    agentOpen,
    setAgentOpen,
    agentWidth,
    setAgentWidth,
    agentHeight,
    setAgentHeight,
    agentExpanded,
    setAgentExpanded,
    agentDock,
    setAgentDock,
  };
}
