<script setup lang="ts">
import type { FolderStyle } from "../lib/folderStyle";
import Icon from "./Icon.vue";

defineProps<{ appearance: FolderStyle }>();
</script>

<template>
  <span class="folder-stamp" :data-color="appearance.color" aria-hidden="true"><Icon :name="appearance.icon" /></span>
</template>

<style>
[data-color="0"] { --tone: #516c86; --wash: #e3ebf2 }
[data-color="1"] { --tone: #aa572d; --wash: #f9e8d9 }
[data-color="2"] { --tone: #3d7457; --wash: #e0eee3 }
[data-color="3"] { --tone: #725e8f; --wash: #ede7f4 }
[data-color="4"] { --tone: #a6721f; --wash: #f9efcf }
[data-color="5"] { --tone: #26746b; --wash: #dcf0ec }
.folder-stamp { display: inline-grid; place-items: center; flex: none; width: 27px; height: 27px; border-radius: 8px; background: var(--wash) }
:is(.night,.black) .folder-stamp { background: color-mix(in srgb,var(--tone) 36%,var(--paper)); --stamp-ink: var(--wash) }
.folder-stamp .ico, .row .folder-stamp .ico { width: 18px; height: 18px; color: var(--stamp-ink,var(--tone)); fill: none; stroke: currentColor; stroke-width: 1.75; stroke-linecap: round; stroke-linejoin: round }
</style>
