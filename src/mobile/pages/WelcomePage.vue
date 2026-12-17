<script setup lang="ts">
import Icon from "../Icon.vue";
import { go, reset } from "../nav";
import { useMobile } from "../store";

const store = useMobile();

function later() {
  store.skipWelcome();
  reset({ p: "files", path: "" });
}
</script>

<template>
  <div class="page bare">
    <div class="scroll">
      <div class="center welcome">
        <img class="logo" src="/spark.png" alt="" />
        <h2>Spark</h2>
        <p class="lead">从 WebDAV 同步笔记，随时阅读。</p>
        <ul class="facts">
          <li><button @click="go({ p: 'form', id: null })"><Icon name="cloud" :size="20" /><span>连接你的云端笔记库<small>支持 WebDAV 服务</small></span><Icon name="chev" :size="17" /></button></li>
          <li><Icon name="eye" :size="20" /><span>随时查阅<small>在手机上搜索和查看笔记。</small></span></li>
          <li><Icon name="lock" :size="20" /><span>本地保护<small>密码保存在系统密钥库。</small></span></li>
        </ul>
        <button class="btn pri block" @click="go({ p: 'form', id: null })"><Icon name="plus" :size="18" />添加笔记库</button>
        <button class="btn text block" style="margin-top: 8px" @click="later">以后再说</button>
      </div>
    </div>
  </div>
</template>
