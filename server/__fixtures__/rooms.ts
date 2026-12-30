/** Test-only helpers that seat players and start real rooms through the service. */

import { PLAYER_COLORS } from "../../src/lib/setup/validate";
import type { RoomService } from "../rooms";

export interface SeatedPlayer {
  readonly id: string;
  readonly token: string;
}

export const requireToken = (token: string | undefined): string => {
  if (token === undefined) throw new Error("Expected a participant token.");
  return token;
};

export const seatPlayers = async (service: RoomService, count: number) => {
  const host = service.createRoom("Team 1", PLAYER_COLORS[0]);
  const code = host.room.code;
  const players: SeatedPlayer[] = [
    { id: host.selfPlayerId, token: requireToken(host.participantToken) },
  ];
  for (let index = 1; index < count; index += 1) {
    const joined = await service.joinRoom(code, `Team ${index + 1}`, PLAYER_COLORS[index]!);
    players.push({ id: joined.selfPlayerId, token: requireToken(joined.participantToken) });
  }
  return { code, players };
};

export const startRoom = async (service: RoomService, count: number) => {
  const { code, players } = await seatPlayers(service, count);
  for (const player of players) await service.setReady(code, player.token, true);
  const started = await service.startMatch(code, players[0]!.token);
  return { code, players, matchId: started.room.matchId! };
};
