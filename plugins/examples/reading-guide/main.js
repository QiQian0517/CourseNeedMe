const line = document.createElement('div')
line.id = 'cnm-reading-guide'
line.setAttribute('aria-hidden', 'true')
document.documentElement.append(line)
window.addEventListener('pointermove', event => {
  line.style.top = event.clientY + 'px'
}, { signal })
signal.addEventListener('abort', () => line.remove(), { once: true })
