(function () {
  'use strict'

  const DATA = JSON.parse(document.getElementById('noctuaplan-data').textContent)
  const ROW_HEIGHT = DATA.rowHeight || 30
  const PRESETS = { day: 28, week: 10, month: 3.5, year: 1 }
  const ZOOM_MIN = 1
  const ZOOM_MAX = 112
  const ZOOM_BASE = PRESETS.day
  const ZOOM_STEP = 1.25
  const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']
  const DAY_MS = 86400000
  const toDay = (iso) => Date.parse(iso + 'T00:00:00Z') / DAY_MS
  const toISO = (day) => new Date(day * DAY_MS).toISOString().slice(0, 10)
  const weekday = (day) => (((day + 3) % 7) + 7) % 7
  const ESCAPES = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }
  const esc = (value) => String(value == null ? '' : value).replace(/[&<>"']/g, (ch) => ESCAPES[ch] || ch)
  const clampZoom = (pxPerDay) => Math.max(ZOOM_MIN, Math.min(ZOOM_MAX, pxPerDay))
  const zoomLevel = (pxPerDay) => (pxPerDay >= 18 ? 'day' : pxPerDay >= 4 ? 'week' : 'month')
  const zoomPercent = (pxPerDay) => Math.round((pxPerDay / ZOOM_BASE) * 100)
  const zoomSliderValue = (pxPerDay) => Math.round((Math.log(clampZoom(pxPerDay) / ZOOM_MIN) / Math.log(ZOOM_MAX / ZOOM_MIN)) * 100)
  const zoomFromSliderValue = (value) => clampZoom(ZOOM_MIN * Math.pow(ZOOM_MAX / ZOOM_MIN, value / 100))

  const workspace = document.getElementById('workspace')
  const gridPane = document.getElementById('grid-pane')
  const ganttPane = document.getElementById('gantt-pane')
  const gridContent = document.getElementById('grid-content')
  const ganttContent = document.getElementById('gantt-content')
  const notesDrawer = document.getElementById('notes-drawer')
  const notesSub = document.getElementById('notes-sub')
  const notesTitle = document.getElementById('notes-title')
  const notesBody = document.getElementById('notes-body')
  const searchInput = document.getElementById('filter-search')
  const assigneeSelect = document.getElementById('filter-assignee')
  const zoomPreset = document.getElementById('zoom-preset')
  const zoomSlider = document.getElementById('zoom-slider')
  const zoomLabel = document.getElementById('zoom-level')
  const zoomOut = document.getElementById('zoom-out')
  const zoomIn = document.getElementById('zoom-in')
  const criticalInput = document.getElementById('critical')
  const columnsButton = document.getElementById('columns-btn')
  const columnsPopup = document.getElementById('columns-popup')
  const resetColumns = document.getElementById('reset-columns')
  const themeButton = document.getElementById('theme-toggle')
  const sidebar = document.getElementById('sidebar')
  const sidebarToggle = document.getElementById('toggle-sidebar')
  const splitter = document.getElementById('splitter')

  const byId = new Map(DATA.rows.map((row) => [row.id, row]))
  const workingWeekdays = DATA.workingWeekdays.length ? new Set(DATA.workingWeekdays) : new Set([0, 1, 2, 3, 4, 5, 6])
  const holidayDays = new Set(DATA.holidayDays || [])
  const isWorking = (day) => workingWeekdays.has(weekday(day)) && !holidayDays.has(day)

  const state = {
    view: 'split',
    pxPerDay: clampZoom(Number(DATA.defaultPxPerDay) || ZOOM_BASE),
    critical: false,
    search: '',
    assignee: '',
    hidden: new Set(DATA.columns.filter((column) => !column.visible).map((column) => column.key)),
    collapsed: new Set(),
    theme: window.matchMedia && window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light',
  }

  function timelineRange(start, end, pxPerDay, viewport) {
    const level = zoomLevel(pxPerDay)
    const first = toDay(start) - (level === 'month' ? 30 : 7)
    const origin = first - weekday(first)
    const last = toDay(end) + (level === 'month' ? 120 : 45)
    return { origin, days: Math.max(last - origin, Math.ceil(viewport / pxPerDay)) }
  }

  function headerTiers(pxPerDay, from, to) {
    const split = (keyOf, label) => {
      let start = from
      while (keyOf(toISO(start - 1), start - 1) === keyOf(toISO(start), start)) start--
      const segments = []
      let key = ''
      for (let day = start; ; day++) {
        const iso = toISO(day)
        const next = keyOf(iso, day)
        if (next !== key) {
          if (day > to) break
          segments.push({ from: day, to: day + 1, label: label(iso) })
          key = next
        } else segments[segments.length - 1].to = day + 1
      }
      return segments
    }
    const level = zoomLevel(pxPerDay)
    const month = (iso) => MONTHS[Number(iso.slice(5, 7)) - 1]
    const monthYear = split((iso) => iso.slice(0, 7), (iso) => month(iso) + ' ' + iso.slice(0, 4))
    if (level === 'day') return [monthYear, split((iso) => iso, (iso) => String(Number(iso.slice(8))))]
    if (level === 'week') return [monthYear, split((_, day) => String(day - weekday(day)), (iso) => String(Number(iso.slice(8))))]
    return [split((iso) => iso.slice(0, 4), (iso) => iso.slice(0, 4)), split((iso) => iso.slice(0, 7), month)]
  }

  function connector(type, from, to, rowHeight) {
    const out = type === 'FS' || type === 'FF' ? 1 : -1
    const into = type === 'FS' || type === 'SS' ? -1 : 1
    const a = from.x + 9 * out
    const b = to.x + 9 * into
    let line
    if (out === into) {
      line = 'H' + (out > 0 ? Math.max(a, b) : Math.min(a, b)) + 'V' + to.y + 'H' + to.x
    } else if ((b - a) * out >= 0) {
      line = 'H' + a + 'V' + to.y + 'H' + to.x
    } else {
      line = 'H' + a + 'V' + (from.y + Math.sign(to.y - from.y) * (rowHeight / 2)) + 'H' + b + 'V' + to.y + 'H' + to.x
    }
    return { line: 'M' + from.x + ',' + from.y + line, head: 'M' + to.x + ',' + to.y + 'l' + 6 * into + ',-3.5v7z' }
  }

  function visibleRows() {
    const text = state.search.trim().toLowerCase()
    const assignee = state.assignee
    if (text || assignee) {
      const keep = new Set()
      for (const row of DATA.rows) {
        const tags = (row.assignee || '').split(',').map((tag) => tag.trim())
        if (assignee && !tags.includes(assignee)) continue
        if (text && !(row.name + ' ' + (row.assignee || '')).toLowerCase().includes(text)) continue
        for (let id = row.id; id && !keep.has(id); id = byId.get(id) ? byId.get(id).parent_id : null) keep.add(id)
      }
      return DATA.rows.filter((row) => keep.has(row.id))
    }
    const hidden = new Set()
    return DATA.rows.filter((row) => {
      if (row.parent_id && (hidden.has(row.parent_id) || state.collapsed.has(row.parent_id))) {
        hidden.add(row.id)
        return false
      }
      return true
    })
  }

  function cellHTML(row, column) {
    if (column.kind === 'name') {
      let chevron = '<span class="chevron"></span>'
      if (row.summary) {
        const collapsed = state.collapsed.has(row.id)
        chevron = '<button class="chevron" data-toggle="' + esc(row.id) + '" aria-label="' + (collapsed ? 'Expand' : 'Collapse') + '" aria-expanded="' + String(!collapsed) + '">' + (collapsed ? '▸' : '▾') + '</button>'
      } else if (row.milestone) {
        chevron = '<span class="chevron"><span class="diamond" title="Milestone"></span></span>'
      }
      return '<span class="name" style="padding-left:' + row.depth * 18 + 'px">' + chevron + '<span class="ellipsis">' + esc(row.name) + '</span></span>'
    }
    if (column.kind === 'status') return '<span class="pill ' + esc(row.status) + '">' + esc(row.cells[column.key]) + '</span>'
    if (column.kind === 'notes') {
      return '<button class="notes-btn' + (row.hasNotes ? ' has' : '') + '" data-notes="' + esc(row.id) + '" aria-label="Open notes" title="Open notes">●</button>'
    }
    if (column.kind === 'checkbox') {
      const value = row.cells[column.key]
      if (value === 'true') return '<span class="tick" title="Yes">✓</span>'
      if (value === 'false') return '<span class="tick off" title="No">—</span>'
      return ''
    }
    return esc(row.cells[column.key])
  }

  function renderGrid() {
    const rows = visibleRows()
    const columns = DATA.columns.filter((column) => column.key === 'name' || !state.hidden.has(column.key))
    const head = columns.map((column) => '<th' + (column.align ? ' class="align-' + column.align + '"' : '') + ' style="min-width:' + column.width + 'px">' + esc(column.title) + '</th>').join('')
    const body = rows.map((row) => {
      const classes = ['line', row.summary && 'summary', state.critical && row.critical && 'critical', row.milestone && 'milestone'].filter(Boolean).join(' ')
      const cells = columns.map((column) => {
        const align = column.align ? ' align-' + column.align : ''
        const key = String(column.key).replace(/[^a-zA-Z0-9_-]/g, '-')
        return '<td class="col-' + key + align + '">' + cellHTML(row, column) + '</td>'
      }).join('')
      return '<tr class="' + classes + '" data-id="' + esc(row.id) + '">' + cells + '</tr>'
    }).join('')
    const message = rows.length ? '' : '<p class="empty">' + (DATA.rows.length ? 'No task matches the filter.' : 'No tasks yet.') + '</p>'
    gridContent.innerHTML = '<table class="grid"><thead><tr>' + head + '</tr></thead><tbody>' + body + '</tbody></table>' + message
  }

  function renderGantt() {
    const rows = visibleRows()
    if (!rows.length) {
      ganttContent.innerHTML = '<p class="empty">' + (DATA.rows.length ? 'No task matches the filter.' : 'No tasks yet.') + '</p>'
      return
    }
    const ppd = state.pxPerDay
    const level = zoomLevel(ppd)
    const range = timelineRange(DATA.start, DATA.end, ppd, 1200)
    const width = range.days * ppd
    const height = rows.length * ROW_HEIGHT
    const x = (iso) => (toDay(iso) - range.origin) * ppd
    const todayDay = toDay(DATA.today)

    const tiers = headerTiers(ppd, range.origin, range.origin + range.days)
    const header = '<div class="gantt-head" style="width:' + width + 'px">' + tiers.map((tier, tierIndex) =>
      '<div class="tier">' + tier.map((segment) =>
        '<div class="segment' + (tierIndex === 1 ? ' center' : '') + (tierIndex === 1 && level === 'day' && segment.from === todayDay ? ' today' : '') + '" style="left:' + (segment.from - range.origin) * ppd + 'px;width:' + (segment.to - segment.from) * ppd + 'px"><span>' + esc(segment.label) + '</span></div>'
      ).join('') + '</div>'
    ).join('') + '</div>'

    let offdays = ''
    if (ppd >= 4) {
      for (let day = range.origin; day < range.origin + range.days; day++) {
        if (!isWorking(day)) offdays += '<rect class="off" x="' + (day - range.origin) * ppd + '" y="0" width="' + ppd + '" height="' + height + '"/>'
      }
    }

    const extent = (row) => {
      if (!row.milestone) return [x(row.start), x(row.end) + ppd]
      const mid = x(row.start) + ppd / 2
      return [mid - 8, mid + 8]
    }

    const rowOf = new Map(rows.map((row, index) => [row.id, index]))
    const links = DATA.links.map((link) => {
      const a = rowOf.get(link.pred)
      const b = rowOf.get(link.succ)
      if (a === undefined || b === undefined) return ''
      const pred = byId.get(link.pred)
      const succ = byId.get(link.succ)
      const from = { x: extent(pred)[link.type === 'FS' || link.type === 'FF' ? 1 : 0], y: (a + 0.5) * ROW_HEIGHT }
      const to = { x: extent(succ)[link.type === 'FS' || link.type === 'SS' ? 0 : 1], y: (b + 0.5) * ROW_HEIGHT }
      const path = connector(link.type, from, to, ROW_HEIGHT)
      return '<g class="link' + (state.critical && link.critical ? ' critical' : '') + '"><path d="' + path.line + '"/><path class="head" d="' + path.head + '"/></g>'
    }).join('')

    const todayX = x(DATA.today) + ppd / 2
    const todayLine = todayDay >= range.origin && todayDay < range.origin + range.days
      ? '<line class="today" x1="' + todayX + '" x2="' + todayX + '" y1="0" y2="' + height + '"/>'
      : ''

    const bars = rows.map((row, index) => {
      const y = index * ROW_HEIGHT
      const leftRight = extent(row)
      const left = leftRight[0]
      const right = leftRight[1]
      const barWidth = Math.max(ppd, right - left)
      const baseline = row.baselineStart && row.baselineEnd
        ? '<rect class="baseline" x="' + x(row.baselineStart) + '" y="' + (y + 22) + '" width="' + Math.max(3, x(row.baselineEnd) - x(row.baselineStart) + (row.milestone ? 3 : ppd)) + '" height="4" rx="1"/>'
        : ''
      let shape
      if (row.milestone) {
        shape = '<path class="milestone" d="M' + (left + 8) + ',' + (y + 7) + 'l8,8l-8,8l-8,-8z"/>'
      } else if (row.summary) {
        shape = '<path class="sum" d="M' + left + ',' + (y + 8) + 'H' + right + 'V' + (y + 19) + 'l-5,-5H' + (left + 5) + 'l-5,5z"/><rect class="sumdone" x="' + left + '" y="' + (y + 8) + '" width="' + ((right - left) * row.percent) / 100 + '" height="3"/>'
      } else {
        shape = '<rect class="task ' + esc(row.status) + '" x="' + left + '" y="' + (y + 6) + '" width="' + barWidth + '" height="15" rx="3"/><rect class="done ' + esc(row.status) + '" x="' + left + '" y="' + (y + 6) + '" width="' + (barWidth * row.percent) / 100 + '" height="15" rx="3"/>'
      }
      const labelX = (row.milestone ? right : left + (row.summary ? right - left : barWidth)) + 6
      const label = row.name + (row.assignee && !row.summary ? ' · ' + row.assignee : '')
      const title = row.wbs + ' ' + row.name + '\n' + row.start + ' to ' + row.end + ' · ' + row.duration + 'd · ' + row.percent + '% · float ' + row.float + 'd'
      const classes = ['bar', row.summary && 'summary', state.critical && row.critical && 'critical'].filter(Boolean).join(' ')
      return '<g class="' + classes + '" data-task="' + esc(row.name) + '" data-id="' + esc(row.id) + '" data-notes="' + esc(row.id) + '"><title>' + esc(title) + '</title>' + baseline + shape + '<text x="' + labelX + '" y="' + (y + 18) + '">' + esc(label) + '</text></g>'
    }).join('')

    const svg = '<svg class="gantt" width="' + width + '" height="' + height + '" role="img" aria-label="Gantt chart" xmlns="http://www.w3.org/2000/svg">' +
      '<defs><pattern id="daygrid" width="' + ppd + '" height="4" patternUnits="userSpaceOnUse"><line class="grid" x1="0.5" y1="0" x2="0.5" y2="4"/></pattern></defs>' +
      offdays + (ppd >= 8 ? '<rect x="0" y="0" width="' + width + '" height="' + height + '" fill="url(#daygrid)"/>' : '') +
      todayLine + links + bars + '</svg>'
    ganttContent.innerHTML = header + svg
  }

  function renderAll() {
    renderGrid()
    renderGantt()
  }

  function openNotes(id) {
    const row = byId.get(id)
    if (!row) return
    notesSub.textContent = row.wbs + ' · Notes'
    notesTitle.textContent = row.name
    notesBody.innerHTML = row.notesHTML || '<p class="muted">No notes yet.</p>'
    notesDrawer.hidden = false
  }

  function closeNotes() {
    notesDrawer.hidden = true
  }

  function setView(view) {
    state.view = view
    workspace.className = 'workspace view-' + view
    document.querySelectorAll('[data-view]').forEach((button) => {
      const on = button.dataset.view === view
      button.classList.toggle('on', on)
      button.setAttribute('aria-pressed', String(on))
    })
  }

  function updateZoomControls() {
    const preset = Object.keys(PRESETS).find((key) => Math.abs(PRESETS[key] - state.pxPerDay) < 0.01)
    zoomPreset.value = preset || 'custom'
    zoomSlider.value = String(zoomSliderValue(state.pxPerDay))
    zoomLabel.textContent = zoomPercent(state.pxPerDay) + '%'
    zoomOut.disabled = state.pxPerDay <= ZOOM_MIN
    zoomIn.disabled = state.pxPerDay >= ZOOM_MAX
  }

  function setZoom(nextPxPerDay, anchorClientX) {
    nextPxPerDay = clampZoom(nextPxPerDay)
    if (nextPxPerDay === state.pxPerDay) return
    const oldPxPerDay = state.pxPerDay
    const oldRange = timelineRange(DATA.start, DATA.end, oldPxPerDay, 1200)
    const rect = ganttPane.getBoundingClientRect()
    const offset = anchorClientX == null ? ganttPane.clientWidth / 2 : anchorClientX - rect.left
    const day = oldRange.origin + (ganttPane.scrollLeft + offset) / oldPxPerDay
    const newRange = timelineRange(DATA.start, DATA.end, nextPxPerDay, 1200)
    const left = Math.max(0, (day - newRange.origin) * nextPxPerDay - offset)
    state.pxPerDay = nextPxPerDay
    updateZoomControls()
    renderGantt()
    ganttPane.scrollLeft = left
  }

  function updateThemeButton() {
    themeButton.textContent = state.theme === 'dark' ? '☀' : '☾'
    themeButton.title = 'Theme: ' + state.theme + ' (click to toggle)'
    themeButton.setAttribute('aria-label', 'Theme: ' + state.theme)
  }

  document.querySelectorAll('[data-view]').forEach((button) => button.addEventListener('click', () => setView(button.dataset.view)))
  zoomPreset.addEventListener('change', () => {
    const pxPerDay = PRESETS[zoomPreset.value]
    if (pxPerDay) setZoom(pxPerDay)
  })
  zoomSlider.addEventListener('input', () => setZoom(zoomFromSliderValue(Number(zoomSlider.value))))
  zoomOut.addEventListener('click', () => setZoom(state.pxPerDay / ZOOM_STEP))
  zoomIn.addEventListener('click', () => setZoom(state.pxPerDay * ZOOM_STEP))
  ganttPane.addEventListener(
    'wheel',
    (event) => {
      if (!event.ctrlKey) return
      event.preventDefault()
      setZoom(state.pxPerDay * Math.exp(-event.deltaY * 0.002), event.clientX)
    },
    { passive: false },
  )
  criticalInput.addEventListener('change', () => {
    state.critical = criticalInput.checked
    renderAll()
  })
  searchInput.addEventListener('input', () => {
    state.search = searchInput.value
    renderAll()
  })
  assigneeSelect.addEventListener('change', () => {
    state.assignee = assigneeSelect.value
    renderAll()
  })
  columnsButton.addEventListener('click', (event) => {
    event.stopPropagation()
    const open = columnsPopup.hidden
    columnsPopup.hidden = !open
    columnsButton.setAttribute('aria-expanded', String(open))
  })
  columnsPopup.querySelectorAll('[data-column]').forEach((checkbox) => {
    checkbox.addEventListener('change', () => {
      if (checkbox.checked) state.hidden.delete(checkbox.dataset.column)
      else state.hidden.add(checkbox.dataset.column)
      renderGrid()
    })
  })
  resetColumns.addEventListener('click', () => {
    state.hidden = new Set(DATA.columns.filter((column) => !column.defaultVisible && column.key !== 'name').map((column) => column.key))
    columnsPopup.querySelectorAll('[data-column]').forEach((checkbox) => {
      checkbox.checked = !state.hidden.has(checkbox.dataset.column)
    })
    renderGrid()
  })
  document.addEventListener('click', (event) => {
    if (event.target.closest && !event.target.closest('.menu')) {
      columnsPopup.hidden = true
      columnsButton.setAttribute('aria-expanded', 'false')
    }
  })
  themeButton.addEventListener('click', () => {
    state.theme = state.theme === 'dark' ? 'light' : 'dark'
    document.documentElement.dataset.theme = state.theme
    updateThemeButton()
  })
  sidebarToggle.addEventListener('click', () => {
    const closed = sidebar.classList.toggle('closed')
    sidebarToggle.setAttribute('aria-expanded', String(!closed))
  })
  gridContent.addEventListener('click', (event) => {
    const toggle = event.target.closest ? event.target.closest('[data-toggle]') : null
    if (toggle) {
      const id = toggle.dataset.toggle
      if (state.collapsed.has(id)) state.collapsed.delete(id)
      else state.collapsed.add(id)
      renderAll()
      return
    }
    const notes = event.target.closest ? event.target.closest('[data-notes]') : null
    if (notes) openNotes(notes.dataset.notes)
  })
  ganttContent.addEventListener('click', (event) => {
    const bar = event.target.closest ? event.target.closest('g.bar') : null
    if (bar) openNotes(bar.dataset.id)
  })
  document.getElementById('close-notes').addEventListener('click', closeNotes)
  document.addEventListener('keydown', (event) => {
    if (event.key === 'Escape') {
      closeNotes()
      columnsPopup.hidden = true
      columnsButton.setAttribute('aria-expanded', 'false')
    }
  })

  let dragging = false
  splitter.addEventListener('pointerdown', (event) => {
    if (state.view !== 'split') return
    event.preventDefault()
    dragging = true
    if (splitter.setPointerCapture) splitter.setPointerCapture(event.pointerId)
  })
  window.addEventListener('pointermove', (event) => {
    if (!dragging) return
    const rect = workspace.getBoundingClientRect()
    const width = Math.max(160, Math.min(event.clientX - rect.left, rect.width - 200))
    workspace.style.setProperty('--grid-width', width + 'px')
  })
  window.addEventListener('pointerup', () => {
    dragging = false
  })

  let syncing = false
  const syncScroll = (from, to) => {
    from.addEventListener('scroll', () => {
      if (syncing) return
      syncing = true
      to.scrollTop = from.scrollTop
      setTimeout(() => {
        syncing = false
      }, 0)
    })
  }
  syncScroll(gridPane, ganttPane)
  syncScroll(ganttPane, gridPane)

  document.documentElement.dataset.theme = state.theme
  updateThemeButton()
  updateZoomControls()
  setView('split')
  renderAll()
})()
