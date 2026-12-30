"use client";

import { Check, Clipboard, Home, Link2, LockKeyhole, LogOut, Play, Share2 } from "lucide-react";
import Link from "next/link";
import { useEffect, useMemo, useState, type FormEvent } from "react";
import type { RoomSnapshotMessage } from "../../lib/net/protocol";
import type { ConnectionStatus } from "../../lib/net/roomConnection";
import { leaveLobbyPoints } from "../../lib/presentation/matchNotices";
import { ROBOTS_PER_TEAM_BY_LENGTH } from "../../engine/constants";
import type { Arena } from "../../engine/types";
import { ARENA_CATALOG, ARENA_TOWNS, arenaCatalogEntry, loadArena } from "../../lib/arenas";
import { terrainCounts, type Corner } from "../../lib/presentation/arenaSchematic";
import {
  arenaThemeSchema,
  DEFAULT_ARENA_THEME_ID,
  roomCodeSchema,
  roomConfigSchema,
  HOME_CORNER_LABELS,
  HOME_SLOTS,
  RULES_CHOICES,
  withGameLength,
  type PlayerColor,
  type RoomConfig,
} from "../../lib/setup/validate";
import { roomRulesChoice, RULES_DETAILS } from "../../lib/setup/rulesChoice";
import { ARENA_THEME_ORDER, ARENA_THEMES } from "../../renderer3d/themes";
import { ConfirmPanel } from "../match/ConfirmPanel";
import { MatchNoticeToast } from "../match/MatchNoticeToast";
import { SeatDevices } from "../match/SeatDevices";
import { copyText, shareLink, usesShareSheet } from "../match/share";
import { ArenaSchematic, type SchematicHome } from "../site/ArenaSchematic";
import { MessagePage } from "../site/MessagePage";
import { RoomCode } from "../site/RoomCode";
import { SiteHeader } from "../site/SiteHeader";
import { SoundControl } from "../sound/SoundControl";
import { TeamColorPicker } from "../site/TeamColorPicker";
import { ClaimSeat } from "./ClaimSeat";
import { OpenSeat, TeamRow } from "./TeamRow";
import { useRoom } from "./useRoom";
import { BootCampLink, BootCampPrompt } from "../help/BootCampPrompt";
import { FieldGuideButton, useHelpRules } from "../help/HelpProvider";

const FORMATION_ORDER: readonly RoomConfig["formation"][] = ["beginner", "standard"];
const GAME_LENGTHS = ["melee", "battle"] as const;
const SEAT_COUNT = 4;
const SLOW_REJOIN_MS = 6000;

/** Lobby names and one-line rules summaries for the Quick Start formations. */
const FORMATION_LABELS: Readonly<
  Record<RoomConfig["formation"], { readonly name: string; readonly tagline: string }>
> = {
  beginner: { name: "Beginner", tagline: "All enemies visible, missiles only." },
  standard: {
    name: "Standard",
    tagline: "Hidden enemies, grenades, Zap and one Time Bomb per team.",
  },
};

const LENGTH_LABELS: Readonly<Record<(typeof GAME_LENGTHS)[number], string>> = {
  melee: "Melee",
  battle: "Battle",
};

const CONNECTION_LABELS: Readonly<
  Record<ConnectionStatus, { readonly text: string; readonly tone: string }>
> = {
  connecting: { text: "Connecting", tone: "muted" },
  live: { text: "Live", tone: "live" },
  retrying: { text: "Reconnecting", tone: "rail" },
  outdated: { text: "Update needed", tone: "danger" },
};

const hexColor = (value: number): string => `#${value.toString(16).padStart(6, "0")}`;

export function RoomSetup({ code }: { readonly code: string }) {
  const lobby = useRoom(code);
  const { view, status, error, busy, offeredSeatCode, hasSeat, actions } = lobby;
  const opening = view.kind === "opening" || (view.kind === "lobby" && isStarted(view.snapshot));
  const [slow, setSlow] = useState(false);
  useEffect(() => {
    if (!opening) {
      setSlow(false);
      return;
    }
    const timer = setTimeout(() => setSlow(true), SLOW_REJOIN_MS);
    return () => clearTimeout(timer);
  }, [opening]);

  if (view.kind === "missing") {
    return (
      <MessagePage
        eyebrow={
          <p className="site-label" data-tone="rail">
            {roomCodeSchema.safeParse(code).success ? `Room ${code}` : "Room link"}
          </p>
        }
        title="There is no room with this code"
        text="The code may have a typing mistake, or the room was closed. Check it with whoever sent it, or open a room of your own."
        actions={
          <Link className="site-button" data-variant="go" data-size="lg" href="/">
            <Home size={16} aria-hidden="true" /> Create or join a room
          </Link>
        }
      />
    );
  }
  if (offeredSeatCode !== undefined || view.kind === "claim") {
    return (
      <ClaimSeat
        code={code}
        offeredSeatCode={offeredSeatCode}
        hasSeat={hasSeat}
        error={error}
        busy={busy}
        onJoin={(name, color) => void actions.join(name, color)}
        onOpenSeat={(seatCode) => void actions.openSeat(seatCode)}
        onDismissSeatCode={actions.dismissSeatCode}
      />
    );
  }
  if (view.kind === "opening" || isStarted(view.snapshot)) {
    return (
      <main className="site-page site-center-page">
        <div className="site-center">
          <div className="site-loader" role="status">
            <p className="site-label">
              {view.kind === "opening" ? "Opening your seat" : "Opening the match"}
            </p>
            <RoomCode code={code} />
            <span className="site-scan" aria-hidden="true" />
            <p className="site-fine">
              {view.kind !== "opening"
                ? "The match is on. Loading the arena…"
                : slow
                  ? "The game server has not answered yet. This page keeps trying, and your seat is safe."
                  : "Your seat is saved in this browser."}
            </p>
            {error === undefined ? null : (
              <p className="site-alert" role="alert">
                {error}
              </p>
            )}
            {slow || error !== undefined ? (
              <Link className="site-button" href="/">
                <Home size={15} aria-hidden="true" /> Back to home
              </Link>
            ) : null}
          </div>
        </div>
      </main>
    );
  }
  return (
    <>
      {lobby.notice === null ? null : (
        <MatchNoticeToast
          notice={lobby.notice}
          planning={false}
          busy={busy}
          onRetry={lobby.dismissNotice}
          onDismiss={lobby.dismissNotice}
        />
      )}
      <Lobby
        code={code}
        snapshot={view.snapshot}
        status={status}
        error={error}
        busy={busy}
        usedCode={lobby.usedCode}
        actions={actions}
      />
    </>
  );
}

const isStarted = (snapshot: RoomSnapshotMessage): boolean =>
  snapshot.room.phase === "active" && snapshot.room.matchId !== undefined;

function Lobby({
  code,
  snapshot,
  status,
  error,
  busy,
  usedCode,
  actions,
}: {
  readonly code: string;
  readonly snapshot: RoomSnapshotMessage;
  readonly status: ConnectionStatus;
  readonly error: string | undefined;
  readonly busy: boolean;
  readonly usedCode: string | undefined;
  readonly actions: ReturnType<typeof useRoom>["actions"];
}) {
  const { room, selfPlayerId } = snapshot;
  const [editing, setEditing] = useState(false);
  const [editName, setEditName] = useState("");
  const [editColor, setEditColor] = useState<PlayerColor>("red");
  const [leaving, setLeaving] = useState(false);
  const [shareStatus, setShareStatus] = useState("");
  const [arena, setArena] = useState<Arena>();

  const selfPlayer = room.players.find((player) => player.id === selfPlayerId);
  useEffect(() => {
    if (selfPlayer === undefined || editing) return;
    setEditName(selfPlayer.name);
    setEditColor(selfPlayer.color);
  }, [editing, selfPlayer?.color, selfPlayer?.id, selfPlayer?.name]);

  // Readying up locks the seat; close an open editor rather than strand it.
  useEffect(() => {
    if (selfPlayer?.ready === true) setEditing(false);
  }, [selfPlayer?.ready]);

  useEffect(() => {
    if (shareStatus === "") return;
    const timer = setTimeout(() => setShareStatus(""), 4000);
    return () => clearTimeout(timer);
  }, [shareStatus]);

  const arenaName = room.config.arenaName;
  useEffect(() => {
    let cancelled = false;
    void loadArena(arenaName).then((loaded) => {
      if (!cancelled) setArena(loaded);
    });
    return () => {
      cancelled = true;
    };
  }, [arenaName]);

  const players = room.players;
  const schematicHomes = useMemo(() => {
    const homes: Partial<Record<Corner, SchematicHome>> = {};
    for (const slot of HOME_SLOTS) {
      const corner = HOME_CORNER_LABELS[slot] as Corner;
      const occupant = players.find((player) => player.homeSlot === slot);
      homes[corner] =
        occupant === undefined
          ? {}
          : {
              color: occupant.color,
              label: occupant.name,
              self: occupant.id === selfPlayerId,
            };
    }
    return homes;
  }, [players, selfPlayerId]);

  const self = room.players.find((player) => player.id === selfPlayerId)!;
  const isHost = self.isHost;
  const readyCount = room.players.filter((player) => player.ready).length;
  const full = room.players.length === 4;
  const stillOpen = full ? "" : " Players can still join.";
  const allReady = room.players.length >= 2 && readyCount === room.players.length;
  const openSeats = Math.max(0, SEAT_COUNT - room.players.length);
  const otherNames = room.players
    .filter((player) => player.id !== selfPlayerId)
    .map((player) => player.name);
  const theme = room.config.arenaTheme ?? DEFAULT_ARENA_THEME_ID;
  const rules = roomRulesChoice(room.config);
  useHelpRules(rules);
  const connection = CONNECTION_LABELS[status];
  const counts = arena === undefined ? undefined : terrainCounts(arena);
  const catalogEntry = arenaCatalogEntry(room.config.arenaName);

  const updateConfig = (config: RoomConfig) =>
    void actions.change({ kind: "UpdateConfig", config });
  const claimCorner = (slot: (typeof HOME_SLOTS)[number]) => {
    if (!self.ready) void actions.change({ kind: "SetHomeSlot", homeSlot: slot });
  };
  const saveTeam = (event: FormEvent) => {
    event.preventDefault();
    if (editName === self.name && editColor === self.color) {
      setEditing(false);
      return;
    }
    // Stay in the editor if the name or colour is refused, so the reason makes sense.
    void actions
      .change({ kind: "UpdatePlayer", name: editName, color: editColor })
      .then((saved) => setEditing(!saved));
  };
  const invite = async () => {
    const result = await shareLink({
      title: "RoboArena",
      text: `Join my RoboArena match. Room code ${code}`,
      url: `${window.location.origin}/room/${code}`,
    });
    if (result === "copied") setShareStatus("Link copied. Paste it to whoever should play.");
    if (result === "failed") setShareStatus(`Couldn’t copy the link. Share the code ${code}.`);
  };

  const dockMessage =
    room.players.length < 2
      ? "Next: share the link. A match needs at least two teams, and players can join any time before the start."
      : allReady
        ? isHost
          ? full
            ? "Everyone is ready. You can start the match."
            : "Everyone seated is ready. Start now, or leave the room open for more players."
          : "Everyone seated is ready. The match opens here by itself when the host starts it."
        : self.ready
          ? isHost
            ? `You can start once everyone seated is ready.${stillOpen}`
            : "You are set. The match opens here by itself when the host starts it, and you can close this page until then."
          : `Next: check your team and corner, then ready up.${stillOpen}`;

  return (
    <main className="site-page site-lobby">
      <SiteHeader rail>
        <BootCampLink returnTo={`/room/${code}`} />
        <FieldGuideButton />
        <SeatDevices
          roomCode={code}
          usedCode={usedCode}
          onCreateCode={actions.createSeatCode}
          onSignOutOthers={actions.signOutOtherDevices}
        />
        <Link className="site-button" data-variant="ghost" href="/">
          <Home size={15} aria-hidden="true" /> Home
        </Link>
        <button
          type="button"
          className="site-button"
          data-variant="ghost"
          aria-expanded={leaving}
          onClick={() => setLeaving(true)}
        >
          <LogOut size={15} aria-hidden="true" /> Leave room…
        </button>
        <SoundControl />
      </SiteHeader>

      {leaving ? (
        <div className="room-leave">
          <ConfirmPanel
            title={otherNames.length === 0 ? "Close this room?" : "Leave this room?"}
            points={leaveLobbyPoints({ isHost, otherNames })}
            confirmLabel={otherNames.length === 0 ? "Close room" : "Leave room"}
            tone="danger"
            busy={busy}
            onCancel={() => setLeaving(false)}
            onConfirm={() => void actions.leave()}
          />
        </div>
      ) : null}

      <div className="site-lobby-prompt">
        <BootCampPrompt returnTo={`/room/${code}`} />
      </div>

      <section className="site-lobby-head" aria-labelledby="lobby-title">
        <div className="site-field">
          <h1 id="lobby-title" className="site-label">
            {room.rematch === true ? "Rematch room" : "Private room"}
          </h1>
          <RoomCode code={code} />
        </div>
        <div className="site-lobby-share">
          <p>
            {full
              ? "Every seat is taken. If one frees up, anyone with the link can take it."
              : room.rematch === true
                ? "Everyone from the last match sees an invitation on its results page. Others can join with the link."
                : "Anyone with the link can join until the host starts."}
          </p>
          <div className="site-lobby-share-actions">
            <button
              type="button"
              className="site-button"
              {...(room.players.length < 2 ? { "data-variant": "go" } : {})}
              onClick={() => void invite()}
            >
              {usesShareSheet() ? (
                <>
                  <Share2 size={15} aria-hidden="true" /> Send invite link
                </>
              ) : (
                <>
                  <Link2 size={15} aria-hidden="true" /> Copy invite link
                </>
              )}
            </button>
            <button
              type="button"
              className="site-button"
              data-variant="ghost"
              onClick={() =>
                void copyText(code).then((copied) =>
                  setShareStatus(copied ? "Code copied." : `Couldn’t copy. The code is ${code}.`),
                )
              }
            >
              <Clipboard size={15} aria-hidden="true" /> Copy code
            </button>
            <span className="site-fine" role="status">
              {shareStatus}
            </span>
          </div>
        </div>
        <span className="site-pill" data-tone={connection.tone} role="status">
          <span className="site-lamp" aria-hidden="true" />
          {connection.text}
        </span>
      </section>

      <ul
        className="site-lineup"
        aria-label={`Teams, ${room.players.length} of ${SEAT_COUNT} seats claimed`}
      >
        {room.players.map((player) => (
          <TeamRow
            key={player.id}
            player={player}
            isSelf={player.id === selfPlayerId}
            editing={player.id === selfPlayerId && editing}
            {...(player.id === selfPlayerId
              ? { onEdit: () => setEditing(true) }
              : isHost
                ? {
                    onRemove: () =>
                      void actions.change({ kind: "RemovePlayer", playerId: player.id }),
                  }
                : {})}
          >
            <form className="site-seat-editor" onSubmit={saveTeam}>
              <label className="site-label" htmlFor="lobby-team-name">
                Team name
              </label>
              <input
                id="lobby-team-name"
                className="site-input"
                name="team-name"
                autoComplete="off"
                spellCheck={false}
                value={editName}
                maxLength={24}
                onChange={(event) => setEditName(event.currentTarget.value)}
                required
              />
              <TeamColorPicker value={editColor} onChange={setEditColor} />
              <div className="site-confirm-actions">
                <button type="submit" className="site-button" data-variant="go">
                  Save
                </button>
                <button
                  type="button"
                  className="site-button"
                  data-variant="ghost"
                  onClick={() => setEditing(false)}
                >
                  Cancel
                </button>
              </div>
            </form>
          </TeamRow>
        ))}
        {Array.from({ length: openSeats }, (_, index) => (
          <OpenSeat key={`open-${index}`} code={code} first={index === 0} />
        ))}
      </ul>

      <div className="site-lobby-setup">
        <section className="site-panel site-map-card" aria-labelledby="lobby-map-title">
          <div className="site-map-art">
            {arena === undefined ? (
              <div className="site-schematic site-schematic-placeholder" aria-hidden="true" />
            ) : (
              <ArenaSchematic
                arena={arena}
                theme={theme}
                homes={schematicHomes}
                label={`${catalogEntry.name} map with home corners`}
                {...(self.ready
                  ? {}
                  : {
                      onCornerSelect: (corner: Corner) => {
                        const slot = HOME_SLOTS.find((s) => HOME_CORNER_LABELS[s] === corner);
                        if (slot !== undefined) claimCorner(slot);
                      },
                    })}
              />
            )}
          </div>
          <div className="site-map-info">
            <div className="site-field">
              <label id="lobby-map-title" className="site-label" htmlFor="lobby-map">
                Map
              </label>
              <select
                id="lobby-map"
                className="site-input site-select"
                value={room.config.arenaName}
                disabled={!isHost}
                onChange={(event) => {
                  const config = roomConfigSchema.safeParse({
                    ...room.config,
                    arenaName: event.currentTarget.value,
                  });
                  if (config.success) updateConfig(config.data);
                }}
              >
                {ARENA_TOWNS.map(({ town, label }) => (
                  <optgroup key={town} label={label}>
                    {ARENA_CATALOG.filter((entry) => entry.town === town).map((entry) => (
                      <option key={entry.slug} value={entry.slug}>
                        {entry.name} · {entry.width}×{entry.height}
                      </option>
                    ))}
                  </optgroup>
                ))}
              </select>
            </div>
            <dl className="site-stats">
              <div>
                <dt className="site-label">Size</dt>
                <dd>
                  {catalogEntry.width}×{catalogEntry.height}
                </dd>
              </div>
              <div>
                <dt className="site-label">Walls</dt>
                <dd>{counts === undefined ? "–" : counts.walls + counts.lowWalls}</dd>
              </div>
              <div>
                <dt className="site-label">Bushes</dt>
                <dd>{counts === undefined ? "–" : counts.bushes}</dd>
              </div>
            </dl>
            <fieldset className="site-fieldset" disabled={self.ready}>
              <legend className="site-label">Your home corner</legend>
              <div className="site-corners">
                {HOME_SLOTS.map((slot) => {
                  const occupant = room.players.find((player) => player.homeSlot === slot);
                  const mine = self.homeSlot === slot;
                  const other = occupant !== undefined && !mine ? occupant : undefined;
                  // A held corner stays clickable: the server swaps the two seats.
                  const label = other
                    ? `Home corner ${HOME_CORNER_LABELS[slot]} (swap with ${other.name})`
                    : `Home corner ${HOME_CORNER_LABELS[slot]}`;
                  return (
                    <button
                      key={slot}
                      type="button"
                      className="site-corner"
                      {...(occupant === undefined ? {} : { "data-team": occupant.color })}
                      aria-pressed={mine}
                      aria-label={label}
                      title={label}
                      onClick={() => claimCorner(slot)}
                    >
                      <strong>{HOME_CORNER_LABELS[slot]}</strong>
                      <span>{mine ? "You" : (other?.name ?? "Open")}</span>
                    </button>
                  );
                })}
              </div>
            </fieldset>
            <p className="site-fine">
              {self.ready
                ? "Press Ready below to change your corner."
                : "Your robots start from this corner. Pick one here or on the map. If another team has it, you swap."}
            </p>
          </div>
        </section>

        <section className="site-panel site-rules" aria-label="Match settings">
          <fieldset className="site-fieldset" disabled={!isHost}>
            <legend className="site-label">Game length</legend>
            <div className="site-options" data-columns="2">
              {GAME_LENGTHS.map((gameLength) => (
                <button
                  key={gameLength}
                  type="button"
                  className="site-option"
                  aria-pressed={room.config.gameLength === gameLength}
                  onClick={() => {
                    if (room.config.gameLength !== gameLength)
                      updateConfig(withGameLength(room.config, gameLength));
                  }}
                >
                  <strong>{LENGTH_LABELS[gameLength]}</strong>
                  <span>{ROBOTS_PER_TEAM_BY_LENGTH[gameLength]} robots per team</span>
                </button>
              ))}
            </div>
          </fieldset>
          <fieldset className="site-fieldset" disabled={!isHost}>
            <legend className="site-label">Formation</legend>
            <div className="site-options" data-columns="2">
              {FORMATION_ORDER.map((formation) => (
                <button
                  key={formation}
                  type="button"
                  className="site-option"
                  aria-pressed={room.config.formation === formation}
                  onClick={() => {
                    const config = roomConfigSchema.safeParse({ ...room.config, formation });
                    if (config.success) updateConfig(config.data);
                  }}
                >
                  <strong>{FORMATION_LABELS[formation].name}</strong>
                  <span>{FORMATION_LABELS[formation].tagline}</span>
                </button>
              ))}
            </div>
          </fieldset>
          <fieldset className="site-fieldset" disabled={!isHost}>
            <legend className="site-label">Rules</legend>
            <div className="site-options" data-columns="2">
              {RULES_CHOICES.map((choice) => (
                <button
                  key={choice}
                  type="button"
                  className="site-option"
                  aria-pressed={rules === choice}
                  onClick={() => {
                    if (rules !== choice) updateConfig({ ...room.config, rules: choice });
                  }}
                >
                  <strong>{RULES_DETAILS[choice].name}</strong>
                  <span>{RULES_DETAILS[choice].summary}</span>
                </button>
              ))}
            </div>
          </fieldset>
          <fieldset className="site-fieldset" disabled={!isHost}>
            <legend className="site-label">Arena look</legend>
            <div className="site-options" data-columns="4">
              {ARENA_THEME_ORDER.map((id) => {
                const look = ARENA_THEMES[id];
                return (
                  <button
                    key={id}
                    type="button"
                    className="site-option site-look"
                    aria-pressed={theme === id}
                    title={look.tagline}
                    onClick={() => {
                      const arenaTheme = arenaThemeSchema.safeParse(id);
                      if (arenaTheme.success)
                        updateConfig({ ...room.config, arenaTheme: arenaTheme.data });
                    }}
                  >
                    <span
                      className="site-look-swatch"
                      aria-hidden="true"
                      style={{
                        background: `linear-gradient(180deg, ${look.sky[0]}, ${look.sky[1]} 45%, ${look.sky[2]} 70%, ${look.floor.base} 71%)`,
                        boxShadow: `inset 0 -2px 0 ${hexColor(look.rim.color)}`,
                      }}
                    />
                    <strong>{look.name}</strong>
                  </button>
                );
              })}
            </div>
            <p className="site-fine">{ARENA_THEMES[theme].tagline}</p>
          </fieldset>
          {isHost ? null : (
            <p className="site-fine site-lock-note">
              <LockKeyhole size={13} aria-hidden="true" />
              The host chooses these. Changes show here at once.
            </p>
          )}
        </section>
      </div>

      {error === undefined ? null : (
        <div className="site-lobby-error">
          <p className="site-alert" role="alert">
            {error}
          </p>
          {status === "outdated" ? (
            <button type="button" className="site-button" onClick={() => window.location.reload()}>
              Reload
            </button>
          ) : null}
        </div>
      )}

      <div className="site-dock">
        <div className="site-dock-meter" aria-hidden="true">
          {room.players.map((player) => (
            <span key={player.id} data-team={player.color} data-ready={player.ready} />
          ))}
        </div>
        <p id="lobby-dock-status" className="site-dock-text" role="status">
          <strong>
            {readyCount} of {room.players.length} ready.
          </strong>{" "}
          {dockMessage}
        </p>
        <span className="site-fine site-dock-rules">
          Last team standing wins · {RULES_DETAILS[rules].name} rules ·{" "}
          {room.config.turnLengthSeconds}-second turns
        </span>
        <button
          type="button"
          className="site-button"
          data-size="lg"
          {...(self.ready ? {} : { "data-variant": "go" })}
          onClick={() => void actions.change({ kind: "SetReady", ready: !self.ready })}
        >
          {self.ready ? (
            <>
              <Check size={16} aria-hidden="true" />
              Ready · change
            </>
          ) : (
            "Ready up"
          )}
        </button>
        {isHost ? (
          <button
            type="button"
            className="site-button"
            data-variant="go"
            data-size="lg"
            disabled={!allReady}
            aria-describedby="lobby-dock-status"
            onClick={() => void actions.change({ kind: "StartMatch" })}
          >
            <Play size={15} className="fill-current" aria-hidden="true" />
            Start match
          </button>
        ) : null}
      </div>
    </main>
  );
}
