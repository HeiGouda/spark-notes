<script setup lang="ts">
import { THEMES } from "../lib/themes";
import Icon from "./Icon.vue";
import { READ_FONT_MAX, READ_FONT_MIN, normalizeReadSize } from "./prefs";
import { useMobile } from "./store";

const store = useMobile();

function setSize(raw: number) {
  const size = normalizeReadSize(raw);
  if (size !== store.reader.size) void store.setReader({ size });
  return size;
}

function onSize(e: Event) {
  const el = e.target as HTMLInputElement;
  el.value = String(setSize(Number(el.value)));
}
</script>

<template>
  <div class="seglabel">字号</div>
  <div class="seg size-seg">
    <button type="button" :disabled="store.reader.size <= READ_FONT_MIN" @click="setSize(store.reader.size - 1)">A−</button>
    <input inputmode="numeric" :value="store.reader.size" aria-label="字号" @change="onSize" />
    <button type="button" :disabled="store.reader.size >= READ_FONT_MAX" @click="setSize(store.reader.size + 1)">A＋</button>
  </div>
  <p class="hint" style="padding: 0 16px 8px">{{ READ_FONT_MIN }}–{{ READ_FONT_MAX }} 像素</p>
  <div class="seglabel">主题</div>
  <div class="theme-picker">
    <button v-for="t in THEMES" :key="t.id" type="button" :aria-pressed="store.reader.theme === t.id" @click="store.setReader({ theme: t.id })">
      <span :class="t.id"><Icon v-if="store.reader.theme === t.id" name="check" :size="20" /></span>
      {{ t.name }}
    </button>
  </div>
</template>
