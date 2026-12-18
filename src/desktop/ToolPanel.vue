<script setup lang="ts">
import { defineAsyncComponent, onMounted, ref } from "vue";
import { panel, labels } from "./tools";
const Paste = defineAsyncComponent(() => import("./Paste.vue"));
const Timer = defineAsyncComponent(() => import("./Timer.vue"));
const dialog = ref<HTMLDialogElement>();
onMounted(() => dialog.value?.showModal());
</script>
<template>
  <dialog
    ref="dialog"
    class="spark-tool"
    :class="{ compact: panel === 'timer' }"
    @cancel="panel = null"
  >
    <div class="tool-row">
      <strong style="flex: 1; font-size: 16px">{{
        panel && labels[panel]
      }}</strong><button title="关闭" @click="panel = null">×</button>
    </div>
    <Paste v-if="panel === 'paste'" @close="panel = null" /><Timer v-else />
  </dialog>
</template>
