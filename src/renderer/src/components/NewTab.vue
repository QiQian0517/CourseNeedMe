<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref } from 'vue'

import { webAddress } from '@shared/address'

function submitSearch(event: SubmitEvent): void {
  const url = webAddress(query.value)
  if (!url) return
  event.preventDefault()
  window.location.assign(url)
}

const ENGINE_ACTION = 'https://www.bing.com/search'

interface Site {
  name: string
  url: string
  color: string
  icon?: string
  letter?: string
}

const SITES: Site[] = [
  { name: '哔哩哔哩', url: 'https://www.bilibili.com', icon: 'fa-brands fa-bilibili', color: '#fb7299' },
  { name: 'YouTube', url: 'https://www.youtube.com', icon: 'fa-brands fa-youtube', color: '#ff0033' },
  { name: '知乎', url: 'https://www.zhihu.com', icon: 'fa-brands fa-zhihu', color: '#0b88eb' },
  { name: 'GitHub', url: 'https://github.com', icon: 'fa-brands fa-github', color: '#24292f' },
  { name: '微博', url: 'https://weibo.com', icon: 'fa-brands fa-weibo', color: '#e6162d' },
  { name: '维基百科', url: 'https://zh.wikipedia.org', icon: 'fa-brands fa-wikipedia-w', color: '#3a4149' },
  { name: '百度', url: 'https://www.baidu.com', letter: '百', color: '#2932e1' },
  { name: '淘宝', url: 'https://www.taobao.com', letter: '淘', color: '#ff5000' }
]

const query = ref('')
const now = ref(new Date())
let timer = 0

onMounted(() => {
  timer = window.setInterval(() => {
    now.value = new Date()
  }, 1000)
})

onBeforeUnmount(() => window.clearInterval(timer))

const clock = computed(() =>
  now.value.toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit', hour12: false })
)
const date = computed(() => now.value.toLocaleDateString('zh-CN', { month: 'long', day: 'numeric', weekday: 'long' }))
</script>

<template>
  <main class="newtab">
    <section class="hero">
      <img class="brand" src="/CourseNeedMe.svg" alt="CourseNeedMe" width="68" height="68" />
      <p class="date">{{ date }}</p>
      <h1 class="clock">{{ clock }}</h1>
      <form class="search" :action="ENGINE_ACTION" method="get" @submit="submitSearch">
        <i class="fa-solid fa-magnifying-glass"></i>
        <input v-model="query" name="q" placeholder="搜索网页或输入网址" autocomplete="off" autofocus />
      </form>
    </section>

    <section class="sites">
      <a v-for="site in SITES" :key="site.url" class="site" :href="site.url">
        <span class="tile" :style="{ color: site.color }">
          <i v-if="site.icon" :class="site.icon"></i>
          <template v-else>{{ site.letter }}</template>
        </span>
        <span class="site-name">{{ site.name }}</span>
      </a>
    </section>

    <p class="tip">
      <i class="fa-solid fa-photo-film"></i>
      浏览包含视频的网页时，右侧边栏会自动列出可以下载的视频。
    </p>
  </main>
</template>

<style>
:root {
  color-scheme: light dark;
  --bg: #f5f6f8;
  --text: #1f2329;
  --text-2: #5f6672;
  --tile-bg: #ffffff;
  --tile-shadow: 0 1px 3px rgba(20, 25, 35, 0.08), 0 6px 16px rgba(20, 25, 35, 0.06);
  --accent: #2563eb;
}

@media (prefers-color-scheme: dark) {
  :root {
    --bg: #1b1b1f;
    --text: #e8e9ec;
    --text-2: #a4a9b3;
    --tile-bg: #2a2a2f;
    --tile-shadow: 0 1px 3px rgba(0, 0, 0, 0.4);
    --accent: #6d97f5;
  }
}

* {
  box-sizing: border-box;
}

body {
  margin: 0;
  min-height: 100vh;
  background:
    radial-gradient(900px 420px at 15% -10%, rgba(76, 110, 245, 0.16), transparent 60%),
    radial-gradient(700px 380px at 95% 0%, rgba(236, 72, 153, 0.12), transparent 60%),
    var(--bg);
  color: var(--text);
  font: 15px/1.6 'Segoe UI', 'Microsoft YaHei UI', 'PingFang SC', system-ui, sans-serif;
  -webkit-font-smoothing: antialiased;
}

.newtab {
  min-height: 100vh;
  padding: 11vh 24px 40px;
  display: flex;
  flex-direction: column;
  align-items: center;
}

.hero {
  display: flex;
  flex-direction: column;
  align-items: center;
  text-align: center;
}

.brand {
  width: clamp(44px, 8vh, 76px);
  height: auto;
  margin-bottom: 14px;
}

.date {
  margin: 0;
  color: var(--text-2);
  font-size: 15px;
}

.clock {
  margin: 0 0 30px;
  font-size: 72px;
  font-weight: 300;
  line-height: 1.15;
  letter-spacing: 0.02em;
  font-variant-numeric: tabular-nums;
}

.search {
  display: flex;
  align-items: center;
  width: min(560px, 86vw);
  height: 50px;
  padding: 0 20px;
  border-radius: 25px;
  background: var(--tile-bg);
  box-shadow: var(--tile-shadow);
  color: var(--text-2);
  transition: box-shadow 0.15s;
}

.search:focus-within {
  box-shadow: 0 0 0 2px var(--accent), var(--tile-shadow);
}

.search input {
  flex: 1;
  min-width: 0;
  margin-left: 12px;
  border: 0;
  outline: none;
  background: transparent;
  color: var(--text);
  font: inherit;
}

.search input::placeholder {
  color: var(--text-2);
}

.sites {
  display: grid;
  grid-template-columns: repeat(8, 96px);
  justify-content: center;
  gap: 18px 8px;
  margin-top: 52px;
}

@media (max-width: 880px) {
  .sites {
    grid-template-columns: repeat(4, 96px);
  }
}

.site {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 8px;
  color: inherit;
  text-decoration: none;
}

.tile {
  display: flex;
  align-items: center;
  justify-content: center;
  width: 56px;
  height: 56px;
  border-radius: 16px;
  background: var(--tile-bg);
  box-shadow: var(--tile-shadow);
  font-size: 26px;
  font-weight: 700;
  transition:
    transform 0.15s,
    box-shadow 0.15s;
}

.site:hover .tile {
  transform: translateY(-3px);
  box-shadow: 0 8px 22px rgba(20, 25, 35, 0.14);
}

.site-name {
  font-size: 13px;
}

.tip {
  margin: auto 0 0;
  padding-top: 40px;
  color: var(--text-2);
  font-size: 13px;
}

.tip i {
  margin-right: 8px;
  color: var(--accent);
}
</style>
