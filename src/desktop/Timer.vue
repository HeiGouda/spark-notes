<script setup lang="ts">
import { computed, ref } from "vue";
import { ask } from "@tauri-apps/plugin-dialog";
import {
  timer as t,
  update,
  phases,
  timeText,
  now,
  warning,
  unlockSound,
  abandon,
  pause,
} from "./clock";
const goal = ref(t.value.goal);
const settings = ref([...t.value.minutes, t.value.interval]);
const today = computed(() => new Date(now.value).toDateString());
const days = computed(() =>
  Array.from({ length: 7 }, (_, i) => {
    const date = new Date(today.value);
    date.setDate(date.getDate() - i);
    const rows = t.value.history.filter(
      (h) => new Date(h.end).toDateString() === date.toDateString(),
    );
    return {
      name: i ? date.toLocaleDateString() : "今天",
      count: rows.length,
      total: rows.reduce((a, b) => a + b.minutes, 0),
    };
  }),
);
function toggle() {
  unlockSound();
  const running = t.value.deadline;
  void update((s) => {
    if (s.deadline !== running) return;
    if (running) return pause(s);
    s.done = "";
    if (!s.left) {
      s.duration = s.minutes[s.phase] * 60000;
      if (!s.phase) s.goal = goal.value;
    }
    s.deadline = now.value + (s.left || s.duration);
    s.left = 0;
  });
}
async function stop() {
  const { deadline, left } = t.value;
  if (!t.value.phase && !(await ask("放弃本轮专注？本轮不计入统计。"))) return;
  await update((s) => {
    if (s.deadline === deadline && s.left === left) abandon(s);
  });
}
async function notify() {
  if (t.value.notify) return update((s) => (s.notify = false));
  try {
    if ((await Notification.requestPermission()) === "granted")
      return update((s) => (s.notify = true));
  } catch {}
  warning.value = "系统未授权或不支持通知，仍会在应用内提醒";
}
</script>
<template>
  <div class="tool-stack">
    <small
      >{{ t.done || "第 " + (t.round + 1) + " 轮" }} ·
      {{ phases[t.phase] }}</small
    >
    <strong class="digits">{{ timeText }}</strong>
    <progress
      :max="t.duration || 1"
      :value="
        t.duration ? t.duration - (t.deadline ? t.deadline - now : t.left) : 0
      "
    />
    <input
      v-if="!t.phase"
      v-model="goal"
      :disabled="!!t.duration"
      placeholder="本轮目标（可选）"
      maxlength="120"
    />
    <div class="tool-row">
      <button class="chosen" @click="toggle">
        {{ t.deadline ? "暂停" : t.left ? "继续" : "开始" + phases[t.phase] }}
      </button>
      <button v-if="t.duration || t.phase" @click="stop">
        {{ t.phase ? "跳过休息" : "放弃本轮" }}
      </button>
    </div>
    <small v-if="warning">{{ warning }}</small>
    <details>
      <summary>
        今天 · {{ days[0].count }} 轮 · {{ days[0].total }} 分钟
      </summary>
      <p v-for="d in days.slice(1)" :key="d.name">
        {{ d.name }}　{{ d.count }} 轮　{{ d.total }} 分钟
      </p>
    </details>
    <details>
      <summary>时长与提醒</summary>
      <form
        class="tool-stack"
        @submit.prevent="
          update((s) => {
            s.minutes = settings.slice(0, 3);
            s.interval = settings[3];
          })
        "
      >
        <label v-for="(p, i) in [...phases, '长休息间隔']" :key="p"
          >{{ p }}
          <input
            v-model.number="settings[i]"
            required
            type="number"
            min="1"
            max="180"
          />
          {{ i === 3 ? "轮" : "分钟" }}</label
        >
        <div class="tool-row">
          <button>保存时长（下一阶段生效）</button>
          <button
            type="button"
            :class="{ chosen: t.sound }"
            @click="update((s) => (s.sound = !s.sound))"
          >
            提示音
          </button>
          <button type="button" :class="{ chosen: t.notify }" @click="notify">
            系统通知
          </button>
        </div>
      </form>
    </details>
  </div>
</template>
<style scoped>
.digits {
  font-size: 60px;
  text-align: center;
  letter-spacing: 0.03em;
  font-variant-numeric: tabular-nums;
}
progress {
  width: 100%;
  height: 6px;
  accent-color: #dc684a;
}
summary {
  padding: 8px 0;
  cursor: pointer;
}
p {
  line-height: 2;
  color: var(--muted);
}
</style>
