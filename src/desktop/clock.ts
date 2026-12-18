import { computed, ref } from "vue";
import { ask } from "@tauri-apps/plugin-dialog";
import { getAllWindows } from "@tauri-apps/api/window";

export const phases = ["专注", "短休息", "长休息"];
export function initial() {
  return {
    phase: 0,
    minutes: [25, 5, 15],
    interval: 4,
    round: 0,
    deadline: 0,
    left: 0,
    duration: 0,
    goal: "",
    done: "",
    sound: true,
    notify: false,
    history: [] as { end: number; minutes: number }[],
  };
}
type Timer = ReturnType<typeof initial>;
export function settle(t: Timer, now: number) {
  if (!t.deadline || now < t.deadline) return false;
  t.done = phases[t.phase] + "已完成";
  if (t.phase === 0) {
    t.history.push({ end: t.deadline, minutes: t.duration / 60000 });
    if (++t.round >= t.interval) {
      t.round = 0;
      t.phase = 2;
    } else t.phase = 1;
  } else t.phase = 0;
  t.left = t.deadline = t.duration = 0;
  return true;
}
const key = "spark.timer.v1";
function read(): Timer {
  return JSON.parse(localStorage.getItem(key) || "null") ?? initial();
}
export const timer = ref(initial()),
  now = ref(Date.now()),
  warning = ref("");
export const timeText = computed(() => {
  const t = timer.value;
  const s = Math.max(
    0,
    Math.ceil(
      (t.deadline
        ? t.deadline - now.value
        : t.left || t.minutes[t.phase] * 60000) / 1000,
    ),
  );
  return [Math.floor(s / 60), s % 60]
    .map((n) => String(n).padStart(2, "0"))
    .join(":");
});
let audio: AudioContext | undefined;
export function unlockSound() {
  try {
    audio ??= new AudioContext();
    void audio.resume();
  } catch {
    warning.value = "设备不支持提示音";
  }
}
function remind(t: Timer) {
  if (t.sound) {
    try {
      audio ??= new AudioContext();
      const tone = audio.createOscillator(),
        gain = audio.createGain();
      tone.frequency.value = 740;
      gain.gain.setValueAtTime(0.18, audio.currentTime);
      gain.gain.exponentialRampToValueAtTime(0.001, audio.currentTime + 0.85);
      tone.connect(gain).connect(audio.destination);
      tone.start();
      tone.stop(audio.currentTime + 0.9);
    } catch {
      warning.value = "提示音播放失败";
    }
  }
  if (t.notify && window.Notification?.permission === "granted") {
    try {
      new Notification("Spark", { body: t.done, tag: key });
    } catch {
      warning.value = "系统通知不可用";
    }
  }
}
// 每个窗口拿到同一把锁后重新读取状态，防止重复结算。
export async function update(edit?: (t: Timer) => void) {
  const apply = () => {
    const t = read();
    now.value = Date.now();
    const finished = settle(t, now.value);
    if (!finished) edit?.(t);
    if (finished || edit) localStorage.setItem(key, JSON.stringify(t));
    timer.value = t;
    if (finished) remind(t);
  };
  try {
    if (navigator.locks) await navigator.locks.request(key, apply);
    else apply();
    return true;
  } catch {
    warning.value = "无法保存计时，请检查本机存储空间";
    return false;
  }
}
export function observeClock() {
  const refresh = () => {
    now.value = Date.now();
    try {
      timer.value = read();
      if (timer.value.deadline && timer.value.deadline <= now.value)
        void update();
    } catch {
      warning.value = "无法读取番茄钟记录";
    }
  };
  refresh();
  addEventListener("storage", (e) => {
    if (e.key === key) refresh();
  });
  addEventListener("focus", refresh);
  setInterval(() => {
    if (!timer.value.deadline) return;
    now.value = Date.now();
    if (timer.value.deadline <= now.value) void update();
  }, 500);
}
export function pause(t: Timer) {
  if (t.deadline) {
    t.left = Math.max(1, t.deadline - now.value);
    t.deadline = 0;
  }
}
export function abandon(t: Timer) {
  t.phase = t.left = t.duration = t.deadline = 0;
  t.done = "";
}
export async function confirmTimerExit() {
  if (!timer.value.deadline || (await getAllWindows()).length > 1) return true;
  const end = timer.value.deadline;
  const keep = await ask("番茄钟仍在运行，要暂停并退出吗？", {
    okLabel: "暂停并退出",
    cancelLabel: "其他选择",
  });
  if (
    !keep &&
    !(await ask("放弃本轮并退出？本轮不计入统计。", {
      okLabel: "放弃并退出",
      cancelLabel: "取消",
    }))
  )
    return false;
  return update((t) => {
    if (t.deadline === end) (keep ? pause : abandon)(t);
  });
}
