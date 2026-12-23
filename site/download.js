// Offers the download for the computer the page is read on. Without this, every link is there all the same.
const agent = navigator.userAgent
const os = /Android/.test(agent) ? '' // (a phone: the app is for TVs)
  : /iPhone|iPad/.test(agent) || (/Mac/.test(agent) && navigator.maxTouchPoints > 1) ? ''
    : /Windows/.test(agent) ? 'windows' : /Mac/.test(agent) ? 'mac' : /Linux/.test(agent) ? 'linux' : ''
const row = os && document.querySelector(`[data-os="${os}"]`)
if (row) {
  row.classList.add('yours')
  const main = document.getElementById('main-download')
  main.textContent = `Download for ${row.querySelector('h4').textContent}`
  // A Mac's browser doesn't say which processor it has: the list, where both are, is the safe place to go
  if (os !== 'mac') main.href = row.querySelector('.button').href
}
