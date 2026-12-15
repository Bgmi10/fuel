import { createServer } from "node:http";
import next from "next";
import { Server } from "socket.io";

import { setSocketServer } from "./src/lib/socket-runtime";
import { prisma } from "./prisma";
import {
  completeFinishedBroadcasts,
  rollSessions,
  startDueBroadcasts,
  syncLoopFlags,
} from "./src/lib/tv/broadcast-service";
import { handleMosaicReady } from "./src/lib/tv/mosaic-notify";
import {
  resumeMosaicJobs,
  setMosaicNotifier,
} from "./src/lib/tv/mosaic-service";
import {
  publishBroadcastClear,
  publishBroadcastState,
} from "./src/lib/tv/realtime";
import { adminBranchRoom, pairingRoom, tvRoom } from "./src/lib/tv/rooms";
import { verifyAdminSocketToken } from "./src/lib/tv/security";
import {
  cleanupPairingSessions,
  findDeviceByToken,
  getTvState,
} from "./src/lib/tv/tv-service";

/**
 * Realtime contract
 *
 * TV  -> server
 *   tv:pairing:join   { pairingCode }                    ack { success }
 *   tv:authenticate   { deviceToken }                    ack { success, data: TvState }
 *   tv:status         { broadcastId, phaseIndex, state, message? }
 *
 * server -> TV   (room tv:{deviceId})
 *   tv:paired         { deviceId, deviceToken, ... }     (pairing room only)
 *   broadcast:state   BroadcastPlan   start / pause / resume / finish / layout edit /
 *                                     loop flag change / mosaic video ready. TVs apply it
 *                                     only if its version is newer, and key tiles by
 *                                     exercise id so unchanged videos keep playing.
 *   broadcast:clear   { broadcastId, reason }            admin stop, or replaced by
 *                                                        the next schedule
 *   tv:revoked        { deviceId }
 *
 * Admin browser -> server
 *   admin:subscribe   { token, branchId }                ack { success, data }
 *   Admin sockets can only listen. Every command is a REST call.
 *
 * server -> admin   (room admin:branch:{branchId})
 *   tv:device-status  { deviceId, isOnline, lastSeenAt }
 *   tv:status         { deviceId, broadcastId, phaseIndex, state, message?, at }
 *   broadcast:status  { broadcastId, status, version }
 *
 * Sweeper (every second)
 *   1. start SCHEDULED broadcasts whose nextSessionStartsAt has arrived
 *      (replacing whatever is looping on the same TVs)
 *   2. complete plans that ran out and do not loop
 *   3. every 5s: re-publish running broadcasts whose loop flag changed
 *   4. every 5 min: tidy expired pairing codes
 *
 * Mosaic videos
 *   Each TV layout is rendered into ONE 720p video by ffmpeg (src/lib/tv/mosaic-*.ts).
 *   When a render finishes, handleMosaicReady() bumps the version of the running
 *   broadcasts that use it and pushes the new plan to their TVs.
 */

const dev = process.env.NODE_ENV !== "production";
const hostname = process.env.HOSTNAME || "0.0.0.0";
const port = Number(process.env.PORT || 3001);

/** A schedule must start within about a second of its time. */
const SWEEP_INTERVAL_MS = 1_000;
const LOOP_SYNC_EVERY_SWEEPS = 5;
const PAIRING_CLEANUP_EVERY_SWEEPS = 300;
const OFFLINE_GRACE_MS = 1_500;

type TvStatusPayload = {
  deviceId: string;
  broadcastId: string | null;
  phaseIndex: number | null;
  state: string;
  message: string | null;
  at: string;
};

/** Last status per TV, so a newly opened admin page can show it immediately. */
const latestTvStatus = new Map<string, TvStatusPayload>();

const nextApp = next({ dev, hostname, port });
const requestHandler = nextApp.getRequestHandler();

function isTvConnected(io: Server, deviceId: string) {
  return Boolean(io.sockets.adapter.rooms.get(tvRoom(deviceId))?.size);
}

function connectedTvIds(io: Server): Set<string> {
  const ids = new Set<string>();

  for (const [room, sockets] of io.sockets.adapter.rooms) {
    if (room.startsWith("tv:") && sockets.size > 0) {
      ids.add(room.slice(3));
    }
  }

  return ids;
}

function text(value: unknown, max: number): string | null {
  return typeof value === "string" && value ? value.slice(0, max) : null;
}

async function startServer() {
  try {
    await nextApp.prepare();

    // Online flags from before a restart are meaningless.
    await prisma.tvDevice.updateMany({ data: { isOnline: false } });

    const httpServer = createServer(async (request, response) => {
      try {
        await requestHandler(request, response);
      } catch (error) {
        console.error("Next.js request error:", error);

        if (!response.headersSent) {
          response.statusCode = 500;
          response.end("Internal server error");
        }
      }
    });

    const io = new Server(httpServer, {
      path: "/socket.io",
      cors: {
        origin: dev
          ? ["http://localhost:3000", "http://localhost:8081", "http://localhost:8082"]
          : [process.env.NEXT_PUBLIC_APP_URL].filter((o): o is string => Boolean(o)),
        methods: ["GET", "POST"],
        credentials: true,
      },
      transports: ["websocket", "polling"],
    });

    setSocketServer(io);

    // Mosaic videos: push the new plan to the TVs when a render finishes,
    // and re-queue renders that a restart interrupted.
    setMosaicNotifier((hash) => handleMosaicReady(io, hash));
    void resumeMosaicJobs();

    io.on("connection", (socket) => {
      // ------------------------------------------------------------
      // Pairing
      // ------------------------------------------------------------
      socket.on(
        "tv:pairing:join",
        (
          payload: { pairingCode?: string },
          acknowledge?: (response: { success: boolean; message?: string }) => void
        ) => {
          const code = payload?.pairingCode?.trim().toUpperCase();

          if (!code) {
            acknowledge?.({ success: false, message: "Pairing code is required." });
            return;
          }

          void socket.join(pairingRoom(code));
          acknowledge?.({ success: true });
        }
      );

      // ------------------------------------------------------------
      // TV authentication. The ack carries the full state, so a TV that
      // reboots mid-workout rejoins the running plan with one round trip.
      // ------------------------------------------------------------
      socket.on(
        "tv:authenticate",
        async (
          payload: { deviceToken?: string },
          acknowledge?: (response: {
            success: boolean;
            message?: string;
            data?: Awaited<ReturnType<typeof getTvState>>;
          }) => void
        ) => {
          try {
            const device = await findDeviceByToken(payload?.deviceToken?.trim() ?? "");

            if (!device) {
              acknowledge?.({ success: false, message: "Invalid TV credentials." });
              return;
            }

            socket.data.deviceId = device.id;
            socket.data.branchId = device.branchId;

            await socket.join(tvRoom(device.id));

            const now = new Date();

            await prisma.tvDevice.update({
              where: { id: device.id },
              data: { isOnline: true, lastSeenAt: now },
            });

            io.to(adminBranchRoom(device.branchId)).emit("tv:device-status", {
              deviceId: device.id,
              isOnline: true,
              lastSeenAt: now.toISOString(),
            });

            acknowledge?.({ success: true, data: await getTvState(device) });
          } catch (error) {
            console.error("TV authentication error:", error);
            acknowledge?.({ success: false, message: "Unable to authenticate TV." });
          }
        }
      );

      // ------------------------------------------------------------
      // TV -> admin status relay. Identity always comes from the
      // authenticated socket, never from the payload.
      // ------------------------------------------------------------
      socket.on(
        "tv:status",
        (payload: {
          broadcastId?: string;
          phaseIndex?: number;
          state?: string;
          message?: string;
        }) => {
          const deviceId = socket.data.deviceId as string | undefined;
          const branchId = socket.data.branchId as string | undefined;

          if (!deviceId || !branchId) {
            return;
          }

          const status: TvStatusPayload = {
            deviceId,
            broadcastId: text(payload?.broadcastId, 64),
            phaseIndex: Number.isInteger(payload?.phaseIndex)
              ? (payload.phaseIndex as number)
              : null,
            state: text(payload?.state, 24) ?? "UNKNOWN",
            message: text(payload?.message, 200),
            at: new Date().toISOString(),
          };

          latestTvStatus.set(deviceId, status);
          io.to(adminBranchRoom(branchId)).emit("tv:status", status);
        }
      );

      // ------------------------------------------------------------
      // Admin subscription (listen only)
      // ------------------------------------------------------------
      socket.on(
        "admin:subscribe",
        async (
          payload: { token?: string; branchId?: string },
          acknowledge?: (response: {
            success: boolean;
            message?: string;
            data?: {
              onlineDeviceIds: string[];
              statuses: TvStatusPayload[];
            };
          }) => void
        ) => {
          try {
            const branchId = payload?.branchId?.trim();

            if (!branchId || !verifyAdminSocketToken(payload?.token)) {
              acknowledge?.({ success: false, message: "Not authorised." });
              return;
            }

            await socket.join(adminBranchRoom(branchId));

            const devices = await prisma.tvDevice.findMany({
              where: { branchId, revokedAt: null },
              select: { id: true },
            });

            const online = connectedTvIds(io);
            const ids = devices.map((device) => device.id);

            acknowledge?.({
              success: true,
              data: {
                onlineDeviceIds: ids.filter((id) => online.has(id)),
                statuses: ids.flatMap((id) => {
                  const status = latestTvStatus.get(id);
                  return status ? [status] : [];
                }),
              },
            });
          } catch (error) {
            console.error("Admin subscribe error:", error);
            acknowledge?.({ success: false, message: "Unable to subscribe." });
          }
        }
      );

      socket.on("disconnect", () => {
        const deviceId = socket.data.deviceId as string | undefined;
        const branchId = socket.data.branchId as string | undefined;

        if (!deviceId || !branchId) {
          return;
        }

        // A TV usually reconnects within a second; avoid flapping.
        setTimeout(async () => {
          if (isTvConnected(io, deviceId)) {
            return;
          }

          try {
            const now = new Date();

            await prisma.tvDevice.updateMany({
              where: { id: deviceId },
              data: { isOnline: false, lastSeenAt: now },
            });

            latestTvStatus.delete(deviceId);

            io.to(adminBranchRoom(branchId)).emit("tv:device-status", {
              deviceId,
              isOnline: false,
              lastSeenAt: now.toISOString(),
            });
          } catch (error) {
            console.error("TV offline update error:", error);
          }
        }, OFFLINE_GRACE_MS);
      });
    });

    // ------------------------------------------------------------
    // Sweeper. Runs every second so a schedule starts on time.
    // `sweeping` stops a slow tick from overlapping the next one.
    // ------------------------------------------------------------
    let sweeping = false;
    let sweeps = 0;

    setInterval(async () => {
      if (sweeping) {
        return;
      }

      sweeping = true;

      try {
        // 1. Auto-start schedules whose time has arrived. Anything that was
        //    running on the same TVs (typically the looping broadcast) is
        //    completed first, so TVs get "clear" and then the new plan.
        for (const ended of await rollSessions()) {
          publishBroadcastClear(io, ended, "STOPPED");
        }

const { started, replaced } = await startDueBroadcasts();

        for (const old of replaced) {
          publishBroadcastClear(io, old, "STOPPED");
        }

        for (const broadcast of started) {
          publishBroadcastState(io, broadcast);
        }

        // 2. Finish plans that ran out and do NOT loop.
        for (const broadcast of await completeFinishedBroadcasts()) {
          publishBroadcastState(io, broadcast);
        }

        sweeps += 1;

        // 3. A later schedule was added or removed: loop vs finish changed.
        if (sweeps % LOOP_SYNC_EVERY_SWEEPS === 0) {
          for (const broadcast of await syncLoopFlags()) {
            publishBroadcastState(io, broadcast);
          }
        }

        // 4. Tidy expired pairing codes.
        if (sweeps % PAIRING_CLEANUP_EVERY_SWEEPS === 0) {
          await cleanupPairingSessions();
        }
      } catch (error) {
        console.error("Broadcast sweeper error:", error);
      } finally {
        sweeping = false;
      }
    }, SWEEP_INTERVAL_MS);

    httpServer.once("error", (error) => {
      console.error("Server error:", error);
      process.exit(1);
    });

    httpServer.listen(port, hostname, () => {
      console.log(`Fuel server running at http://${hostname}:${port}`);
      console.log("Socket.IO path: /socket.io");
    });
  } catch (error) {
    console.error("Unable to start server:", error);
    process.exit(1);
  }
}

void startServer();