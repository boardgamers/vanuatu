import { mountLocalization, localizeTutorial } from "./localization/index.js";
import { mountLesson } from "./tutorial-mount.js";
import "./style.css";
import { registerViewer } from "@boardgamers/protocol/viewer";
import { ChatController } from "@boardgamers/protocol/chat";
import { mountGame } from "./ui.js";
import { listenPlatformUndoMessages } from "./platform-undo.js";
import {
  createBoardThumbnail,
  installPlayerCards,
} from "./host-presentation.js";
registerViewer(
  "vanuatu",
  (ctx) => {
    const localization = mountLocalization(ctx.target);
    const chat = new ChatController();
    let live,
      replaying = false,
      position = 1,
      pending,
      timeout;
    const ui = mountGame(ctx.target, {
      chat,
      onOpenPlayer: ctx.openPlayer,
      onOpenBoardgame: ctx.openBoardgame,
      onPreference: ctx.updatePreference,
      onSetting: ctx.updateSetting,
      onUndo: ctx.undo,
      onMove: (m) =>
        new Promise((resolve, reject) => {
          pending = { resolve, reject };
          timeout = setTimeout(() => {
            pending = undefined;
            reject(
              Error(
                "Waiting for the server. Please refresh if your move has not appeared.",
              ),
            );
          }, 15000);
          ctx.move(m);
        }),
    });
    const stopUndoMessages = listenPlatformUndoMessages(
      window,
      (available, expiresAt) => ui.setUndoAvailable(available, expiresAt),
    );
    const thumbnail = createBoardThumbnail(ctx.target),
      removeCards = installPlayerCards(ctx.target, ctx);
    function info() {
      if (live && replaying)
        ctx.setReplayInfo({
          start: 1,
          current: position,
          end: live.historyLength,
        });
    }
    function seek(index) {
      if (!live) return;
      position = Math.max(1, Math.min(live.historyLength, index));
      ctx.fetchLog({ start: position - 1, end: position - 1 });
      info();
    }
    return {
      chat,
      async onState(state) {
        await localization.ready;
        localization.setState(state);
        live = state;
        if (!replaying) {
          position = state.historyLength;
          ui.render(state);
          ui.setEnabled(true);
        }
        info();
        if (pending) {
          clearTimeout(timeout);
          pending.resolve();
          pending = undefined;
        }
      },
      onPlayer(p) {
        ui.setPlayer(p.index);
      },
      async onPreferences(p) {
        if (!(await localization.setLocale(p.locale ?? p.language))) return;
        ui.setPreferences(p);
      },
      onSettings(settings) {
        ui.setSettings(settings);
      },
      onAvatars(avatars) {
        ui.setAvatars(avatars);
      },
      onUndoAvailable(available) {
        ui.setUndoAvailable(available);
      },
      onError(e) {
        ui.setUndoPending(false);
        clearTimeout(timeout);
        pending?.reject(e);
        pending = undefined;
      },
      onLog(log) {
        if (!replaying) {
          ctx.fetchState();
          return;
        }
        const data = log.data;
        if (data?.frames?.length && log.start === position - 1) {
          ui.render(
            { ...data.frames[0], legal: [], historyLength: position },
            { live: false },
          );
          ui.setEnabled(false);
        }
      },
      onReplayStart() {
        replaying = true;
        ui.stopEffects();
        ui.setEnabled(false);
        seek(live?.historyLength ?? 1);
      },
      onReplayTo(index) {
        replaying = true;
        ui.stopEffects();
        seek(index);
      },
      onReplayEnd() {
        replaying = false;
        ui.setEnabled(true);
        if (live) {
          position = live.historyLength;
          ui.render(live, { live: false });
        }
        ctx.fetchState();
      },
      onThumbnail: (size) =>
        thumbnail.render(
          ctx.target.querySelector(".archipelago"),
          size,
          "#8bcbd4",
        ),
      destroy() {
        stopUndoMessages();
        localization.destroy();
        clearTimeout(timeout);
        pending?.resolve();
        removeCards();
        thumbnail.destroy();
        ui.destroy();
      },
    };
  },
  { tutorial: localizeTutorial(mountLesson) },
);
