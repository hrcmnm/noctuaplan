/* Git Sync plugin UI. Credentials entered in retry dialogs live only in this
   window's JavaScript memory; durable settings live in NoctuaPlan's encrypted vault. */
(function () {
  'use strict'

  var fields = {
    url: document.getElementById('url'),
    branch: document.getElementById('branch'),
    tag: document.getElementById('tag'),
    path: document.getElementById('path'),
    authorName: document.getElementById('author-name'),
    authorEmail: document.getElementById('author-email'),
    message: document.getElementById('message'),
  }
  var statusLine = document.getElementById('status')
  var keyState = document.getElementById('key-state')
  var chooseKey = document.getElementById('choose-key')
  var keyFile = document.getElementById('key-file')
  var removeKey = document.getElementById('remove-key')
  var pullButton = document.getElementById('pull')
  var pushButton = document.getElementById('push')
  var forgetButton = document.getElementById('forget')
  var connectButton = document.getElementById('connect')
  var refInputs = document.getElementById('ref-inputs')
  var refSelectLabel = document.getElementById('ref-select-label')
  var refSelect = document.getElementById('ref-select')
  var tagReadonly = document.getElementById('tag-readonly')
  var treePanel = document.getElementById('tree-panel')
  var treeTitle = document.getElementById('tree-title')
  var treeNote = document.getElementById('tree-note')
  var fileTree = document.getElementById('file-tree')
  var progressBar = document.getElementById('progress')
  var outcome = document.getElementById('outcome')
  var errorBox = document.getElementById('error')
  var warning = document.getElementById('url-warning')
  var keySection = document.getElementById('ssh-key-section')
  var modal = document.getElementById('modal')
  var op = null
  var busy = false
  var httpCredentials = null
  var sshPassphrase = null
  var connection = null
  var treeEntries = []
  var treeTruncated = false
  var collapsedFolders = {}
  var connectGeneration = 0
  var filesGeneration = 0

  function text(value) {
    return value == null ? '' : String(value)
  }

  function settings() {
    return {
      url: fields.url.value.trim(),
      branch: fields.branch.value.trim(),
      tag: fields.tag.value.trim(),
      path: fields.path.value.trim(),
      author_name: fields.authorName.value.trim(),
      author_email: fields.authorEmail.value.trim(),
    }
  }

  function updatePushAvailability() {
    var tagSelected = fields.tag.value.trim() !== ''
    pushButton.disabled = busy || tagSelected
    tagReadonly.hidden = !tagSelected
  }

  function setBusy(value, label) {
    busy = value
    pullButton.disabled = value
    connectButton.disabled = value
    forgetButton.disabled = value
    chooseKey.disabled = value
    removeKey.disabled = value
    updatePushAvailability()
    progressBar.hidden = !value
    if (value) {
      progressBar.removeAttribute('value')
      outcome.textContent = label || 'Working…'
    }
  }

  function progress(message, percent) {
    progressBar.hidden = false
    if (typeof percent === 'number') {
      progressBar.max = 100
      progressBar.value = percent
    }
    outcome.textContent = message || 'Working…'
  }

  function showError(message) {
    errorBox.textContent = message || ''
    errorBox.hidden = !message
  }

  function clearError() {
    showError('')
  }

  function shortHash(value) {
    return value ? String(value).slice(0, 8) : ''
  }

  function isSSH(url) {
    return /^ssh:\/\//i.test(url) || /^[^\s@]+@[^\s:]+:[^\s]+$/.test(url)
  }

  function updateURLHints() {
    var url = fields.url.value.trim()
    warning.hidden = !/^http:\/\//i.test(url)
    keySection.hidden = !isSSH(url)
  }

  function setKeyState(stored) {
    keyState.textContent = stored ? 'SSH private key stored in the encrypted vault' : 'No SSH private key stored'
    removeKey.hidden = !stored
  }

  function button(label, className) {
    var element = document.createElement('button')
    element.type = 'button'
    element.textContent = label
    if (className) element.className = className
    return element
  }

  function modalCard(title, build) {
    return new Promise(function (resolve) {
      modal.textContent = ''
      var card = document.createElement('div')
      card.className = 'modal-card'
      var heading = document.createElement('h2')
      heading.textContent = title
      card.appendChild(heading)
      var actions = document.createElement('div')
      actions.className = 'modal-actions'
      var done = function (value) {
        modal.hidden = true
        modal.textContent = ''
        resolve(value)
      }
      build(card, actions, done)
      card.appendChild(actions)
      modal.appendChild(card)
      modal.hidden = false
      var input = card.querySelector('input')
      if (input) input.focus()
    })
  }

  function askCredentials(message) {
    return modalCard('Git credentials', function (card, actions, done) {
      var note = document.createElement('p')
      note.textContent = message + ' GitHub, GitLab and Bitbucket usually require an access token instead of your account password.'
      card.appendChild(note)
      var userLabel = document.createElement('label')
      userLabel.textContent = 'Username'
      var user = document.createElement('input')
      user.id = 'auth-user'
      user.autocomplete = 'off'
      userLabel.appendChild(user)
      var passwordLabel = document.createElement('label')
      passwordLabel.textContent = 'Password or access token'
      var password = document.createElement('input')
      password.id = 'auth-pass'
      password.type = 'password'
      password.autocomplete = 'off'
      passwordLabel.appendChild(password)
      card.appendChild(userLabel)
      card.appendChild(passwordLabel)
      actions.appendChild(button('Cancel', ''))
      actions.lastChild.addEventListener('click', function () { done(null) })
      var retry = button('Retry', 'primary')
      retry.addEventListener('click', function () {
        if (!user.value || !password.value) return
        done({ username: user.value, password: password.value })
      })
      actions.appendChild(retry)
    })
  }

  function askPassphrase() {
    return modalCard('SSH key passphrase', function (card, actions, done) {
      var note = document.createElement('p')
      note.textContent = 'The stored private key is protected by a passphrase. Enter it to retry; it is kept only until this window closes.'
      card.appendChild(note)
      var label = document.createElement('label')
      label.textContent = 'Passphrase'
      var input = document.createElement('input')
      input.id = 'passphrase'
      input.type = 'password'
      input.autocomplete = 'off'
      label.appendChild(input)
      card.appendChild(label)
      actions.appendChild(button('Cancel', ''))
      actions.lastChild.addEventListener('click', function () { done(null) })
      var retry = button('Retry', 'primary')
      retry.addEventListener('click', function () {
        if (input.value) done(input.value)
      })
      actions.appendChild(retry)
    })
  }

  function askTrustHost(data) {
    return modalCard('Trust this host?', function (card, actions, done) {
      var note = document.createElement('p')
      note.textContent = 'NoctuaPlan has not connected to this SSH host before. Verify the fingerprint with your hosting provider before trusting it.\n\nHost: ' + data.host + '\nKey type: ' + data.key_type + '\nSHA256 fingerprint: ' + data.fingerprint
      card.appendChild(note)
      actions.appendChild(button('Cancel', ''))
      actions.lastChild.addEventListener('click', function () { done(false) })
      var trust = button('Trust and retry', 'primary')
      trust.addEventListener('click', function () { done(true) })
      actions.appendChild(trust)
    })
  }

  function confirmForget() {
    return modalCard('Forget Git Sync settings?', function (card, actions, done) {
      var note = document.createElement('p')
      note.textContent = 'This deletes the stored repository settings, sync baseline and SSH private key for this project. This cannot be undone.'
      card.appendChild(note)
      actions.appendChild(button('Cancel', ''))
      actions.lastChild.addEventListener('click', function () { done(false) })
      var confirm = button('Forget settings', 'primary')
      confirm.addEventListener('click', function () { done(true) })
      actions.appendChild(confirm)
    })
  }

  async function backendWithRetries(action, params) {
    var retry = {}
    var scopedURL = params && params.url ? String(params.url) : fields.url.value.trim()
    for (;;) {
      var request = Object.assign({}, params, retry)
      if (httpCredentials && httpCredentials.url === scopedURL) {
        request.username = httpCredentials.username
        request.password = httpCredentials.password
      }
      if (sshPassphrase && sshPassphrase.url === scopedURL) request.passphrase = sshPassphrase.value
      try {
        return await op.backend(action, request, { onProgress: progress })
      } catch (error) {
        if (error && error.code === 'auth_required') {
          var credentials = await askCredentials(error.message)
          if (!credentials) throw error
          httpCredentials = { url: scopedURL, username: credentials.username, password: credentials.password }
          continue
        }
        if (error && error.code === 'passphrase_required') {
          var passphrase = await askPassphrase()
          if (!passphrase) throw error
          sshPassphrase = { url: scopedURL, value: passphrase }
          continue
        }
        if (error && error.code === 'unknown_host' && error.data) {
          var trust = await askTrustHost(error.data)
          if (!trust) throw error
          retry.accepted_host = error.data.host
          retry.accepted_fingerprint = error.data.fingerprint
          continue
        }
        throw error
      }
    }
  }

  async function alertError(title, error) {
    var message = error && error.message ? error.message : String(error)
    showError(message)
    try {
      await op.alert(title, message)
    } catch (_) {
      // The inline error remains visible if the host dialog cannot be shown.
    }
  }

  async function saveSettings(extra) {
    return op.backend('save', Object.assign(settings(), extra || {}), { onProgress: progress })
  }


  function refKey() {
    return fields.url.value.trim() + '\n' + fields.branch.value.trim() + '\n' + fields.tag.value.trim()
  }

  function clearConnection() {
    connectGeneration++
    filesGeneration++
    connection = null
    treeEntries = []
    treeTruncated = false
    collapsedFolders = {}
    treePanel.hidden = true
    refSelectLabel.hidden = true
    refInputs.hidden = false
    refSelect.textContent = ''
    fileTree.textContent = ''
  }

  function setRefSelection(kind, value) {
    fields.branch.value = kind === 'branch' ? value : ''
    fields.tag.value = kind === 'tag' ? value : ''
    refSelect.value = kind + ':' + value
    updatePushAvailability()
  }

  function option(value, label) {
    var element = document.createElement('option')
    element.value = value
    element.textContent = label
    return element
  }

  function buildRefSelect(data) {
    var previousBranch = fields.branch.value.trim()
    var previousTag = fields.tag.value.trim()
    var branches = Array.isArray(data.branches) ? data.branches.slice() : []
    var tags = Array.isArray(data.tags) ? data.tags.slice() : []
    if (data.empty && branches.length === 0) branches = ['main']
    refSelect.textContent = ''
    if (branches.length) {
      var branchGroup = document.createElement('optgroup')
      branchGroup.label = 'Branches'
      branches.forEach(function (name) { branchGroup.appendChild(option('branch:' + name, name)) })
      refSelect.appendChild(branchGroup)
    }
    if (tags.length) {
      var tagGroup = document.createElement('optgroup')
      tagGroup.label = 'Tags'
      tags.forEach(function (name) { tagGroup.appendChild(option('tag:' + name, name)) })
      refSelect.appendChild(tagGroup)
    }
    if (previousTag && tags.indexOf(previousTag) !== -1) setRefSelection('tag', previousTag)
    else if (previousBranch && branches.indexOf(previousBranch) !== -1) setRefSelection('branch', previousBranch)
    else if (data.default_branch && branches.indexOf(data.default_branch) !== -1) setRefSelection('branch', data.default_branch)
    else if (branches.length) setRefSelection('branch', branches[0])
    else if (tags.length) setRefSelection('tag', tags[0])
    refInputs.hidden = true
    refSelectLabel.hidden = false
  }

  function makeTreeNode() {
    return { folders: new Map(), files: [] }
  }

  function buildTree(entries) {
    var root = makeTreeNode()
    entries.forEach(function (entry) {
      var parts = String(entry.path).split('/')
      var node = root
      for (var i = 0; i < parts.length - 1; i++) {
        var name = parts[i]
        if (!node.folders.has(name)) node.folders.set(name, makeTreeNode())
        node = node.folders.get(name)
      }
      node.files.push({ name: parts[parts.length - 1], path: String(entry.path), selectable: !!entry.selectable })
    })
    return root
  }

  function sortNames(a, b) {
    return a < b ? -1 : a > b ? 1 : 0
  }

  function selectFile(path) {
    fields.path.value = path
    renderTree()
  }

  function newFileHere(folderPath) {
    var value = folderPath ? folderPath + '/project.yaml' : 'project.yaml'
    fields.path.value = value
    renderTree()
    fields.path.focus()
    var start = value.length - 'project.yaml'.length
    fields.path.setSelectionRange(start, start + 'project'.length)
  }

  function newFileButton(folderPath) {
    var element = button('New file here', 'new-file')
    element.addEventListener('click', function (event) {
      event.stopPropagation()
      newFileHere(folderPath)
    })
    return element
  }

  function appendFolder(parent, label, node, folderPath, depth) {
    var row = document.createElement('div')
    row.className = depth === 0 ? 'tree-root-row' : 'tree-folder-row'
    var children = document.createElement('div')
    children.className = 'tree-children'
    if (depth !== 0) {
      var collapsed = collapsedFolders[folderPath] === true
      var toggle = button((collapsed ? '▸ ' : '▾ ') + label, 'tree-toggle')
      toggle.setAttribute('aria-expanded', collapsed ? 'false' : 'true')
      toggle.addEventListener('click', function () {
        collapsedFolders[folderPath] = !collapsedFolders[folderPath]
        renderTree()
      })
      row.appendChild(toggle)
      children.hidden = collapsed
    } else {
      var rootLabel = document.createElement('span')
      rootLabel.textContent = label
      row.appendChild(rootLabel)
    }
    row.appendChild(newFileButton(folderPath))
    parent.appendChild(row)
    parent.appendChild(children)

    var folderNames = Array.from(node.folders.keys()).sort(sortNames)
    folderNames.forEach(function (name) {
      var childPath = folderPath ? folderPath + '/' + name : name
      appendFolder(children, name, node.folders.get(name), childPath, depth + 1)
    })
    node.files.sort(function (a, b) { return sortNames(a.name, b.name) }).forEach(function (file) {
      var fileRow = document.createElement('div')
      fileRow.className = 'tree-file-row'
      var item = button(file.name, 'tree-file')
      item.setAttribute('role', 'treeitem')
      item.setAttribute('aria-selected', fields.path.value.trim() === file.path ? 'true' : 'false')
      if (fields.path.value.trim() === file.path) item.classList.add('selected')
      if (!file.selectable) {
        item.classList.add('not-selectable')
        item.title = 'Only regular files can be synchronized'
        item.disabled = true
      } else {
        item.addEventListener('click', function () { selectFile(file.path) })
      }
      fileRow.appendChild(item)
      children.appendChild(fileRow)
    })
  }

  function renderTree() {
    fileTree.textContent = ''
    if (!connection) return
    if (!treeEntries.length) {
      appendFolder(fileTree, 'Repository root', makeTreeNode(), '', 0)
      var empty = document.createElement('div')
      empty.className = 'tree-empty'
      empty.textContent = connection.empty ? 'This repository is empty. Push can create the first commit.' : 'No files found at this ref.'
      fileTree.appendChild(empty)
      return
    }
    appendFolder(fileTree, 'Repository root', buildTree(treeEntries), '', 0)
  }

  function staleRequest(generation, key) {
    return generation !== filesGeneration || key !== refKey()
  }

  async function loadFiles() {
    if (!connection) return
    var generation = ++filesGeneration
    var key = refKey()
    var params = { url: fields.url.value.trim(), branch: fields.branch.value.trim(), tag: fields.tag.value.trim() }
    treeNote.textContent = 'Loading…'
    try {
      var result = await backendWithRetries('files', params)
      if (staleRequest(generation, key)) return
      var data = result.data || {}
      treeEntries = Array.isArray(data.files) ? data.files : []
      treeTruncated = !!data.truncated
      treeNote.textContent = treeTruncated ? 'Showing the first 20,000 entries' : ''
      renderTree()
    } catch (error) {
      if (!staleRequest(generation, key)) {
        treeNote.textContent = ''
        if (error && error.code === 'auth_required') {
          throw new Error('Browsing the repository needs a username and access token. Enter them when Git Sync asks, or cancel to leave settings unchanged.')
        }
        throw error
      }
    }
  }

  async function reloadFiles() {
    if (busy || !connection) return
    clearError()
    setBusy(true, 'Loading repository files…')
    try {
      await loadFiles()
      outcome.textContent = 'Repository files loaded.'
    } catch (error) {
      outcome.textContent = ''
      await alertError('Could not load repository files', error)
    } finally {
      setBusy(false, '')
      progressBar.hidden = true
    }
  }

  async function connectRepository() {
    if (busy) return
    clearError()
    if (!fields.url.value.trim()) {
      showError('Enter the repository URL.')
      return
    }
    var generation = ++connectGeneration
    var url = fields.url.value.trim()
    setBusy(true, 'Connecting to the repository…')
    try {
      var result = await backendWithRetries('connect', { url: url })
      if (generation !== connectGeneration || url !== fields.url.value.trim()) return
      connection = result.data || {}
      treePanel.hidden = false
      treeEntries = []
      treeTruncated = false
      collapsedFolders = {}
      buildRefSelect(connection)
      renderTree()
      await loadFiles()
      if (generation !== connectGeneration || url !== fields.url.value.trim()) return
      var ref = fields.tag.value.trim() ? 'tag ' + fields.tag.value.trim() : fields.branch.value.trim() ? 'branch ' + fields.branch.value.trim() : 'the remote default'
      outcome.textContent = connection.empty ? 'Connected. The repository is empty; branch main is ready for the first push.' : 'Connected to ' + ref + '.'
    } catch (error) {
      outcome.textContent = ''
      if (error && error.code === 'auth_required') error = new Error('Connecting to the repository needs a username and access token. Enter them when Git Sync asks, or cancel to leave settings unchanged.')
      await alertError('Could not connect to the repository', error)
    } finally {
      setBusy(false, '')
      progressBar.hidden = true
    }
  }

  function requireFields(forPush) {
    if (!fields.url.value.trim() || !fields.path.value.trim()) return 'Enter the repository URL and project file path.'
    if (forPush && !fields.message.value.trim()) return 'Enter a commit message before pushing.'
    if (forPush && (!fields.authorName.value.trim() || !fields.authorEmail.value.trim())) return 'Enter an author name and email before pushing.'
    return ''
  }

  async function pull() {
    if (busy) return
    clearError()
    var missing = requireFields(false)
    if (missing) {
      showError(missing)
      return
    }
    setBusy(true, 'Saving settings…')
    try {
      await saveSettings()
      var result = await backendWithRetries('pull', settings())
      var data = result.data || {}
      var review = await op.propose(result.yaml, 'Pulled from git commit ' + shortHash(data.commit) + (data.branch ? ' on ' + data.branch : '') + '.', { allowNewProject: true })
      if (review.outcome === 'applied' || review.outcome === 'imported' || review.outcome === 'unchanged') {
        await backendWithRetries('accept', { blob: data.blob })
      }
      var where = review.outcome === 'imported' && review.slug ? ' as ' + review.slug : ''
      outcome.textContent = 'Pull ' + review.outcome + where + (data.commit ? ' · ' + shortHash(data.commit) : '')
    } catch (error) {
      outcome.textContent = ''
      await alertError('Pull from git failed', error)
    } finally {
      setBusy(false, '')
      progressBar.hidden = true
    }
  }

  async function push() {
    if (busy) return
    clearError()
    if (fields.tag.value.trim()) {
      showError('Tags are read-only. Choose a branch before pushing.')
      return
    }
    var missing = requireFields(true)
    if (missing) {
      showError(missing)
      return
    }
    setBusy(true, 'Saving settings…')
    try {
      await saveSettings()
      var result = await backendWithRetries('push', Object.assign(settings(), { message: fields.message.value.trim() }))
      var data = result.data || {}
      outcome.textContent = (result.message || 'Push complete') + (data.commit ? ' · ' + shortHash(data.commit) : '')
    } catch (error) {
      outcome.textContent = ''
      if (error && error.code === 'auth_required') {
        await alertError('Push to git failed', new Error('Pushing needs a username and access token. Enter them when Git Sync asks, or cancel to leave the repository unchanged.'))
      } else {
        await alertError(error && error.code === 'conflict' ? 'Git conflict' : 'Push to git failed', error)
      }
    } finally {
      setBusy(false, '')
      progressBar.hidden = true
    }
  }

  async function chooseKeyFile() {
    keyFile.value = ''
    keyFile.click()
  }

  async function keyChosen() {
    var file = keyFile.files && keyFile.files[0]
    if (!file) return
    clearError()
    setBusy(true, 'Storing the SSH key…')
    try {
      var content = await file.text()
      await saveSettings({ key_content: content })
      setKeyState(true)
      outcome.textContent = 'SSH key stored encrypted.'
    } catch (error) {
      outcome.textContent = ''
      await alertError('Could not store the SSH key', error)
    } finally {
      setBusy(false, '')
      progressBar.hidden = true
    }
  }

  async function removeStoredKey() {
    if (busy) return
    clearError()
    setBusy(true, 'Removing the SSH key…')
    try {
      await saveSettings({ remove_key: true })
      setKeyState(false)
      outcome.textContent = 'SSH key removed.'
    } catch (error) {
      outcome.textContent = ''
      await alertError('Could not remove the SSH key', error)
    } finally {
      setBusy(false, '')
      progressBar.hidden = true
    }
  }

  async function forget() {
    if (busy) return
    clearError()
    if (!(await confirmForget())) return
    setBusy(true, 'Forgetting settings…')
    try {
      await op.backend('forget', {}, { onProgress: progress })
      for (var key in fields) fields[key].value = ''
      clearConnection()
      updatePushAvailability()
      httpCredentials = null
      sshPassphrase = null
      setKeyState(false)
      outcome.textContent = 'Stored Git Sync settings were forgotten.'
    } catch (error) {
      outcome.textContent = ''
      await alertError('Could not forget settings', error)
    } finally {
      setBusy(false, '')
      progressBar.hidden = true
    }
  }

  async function start() {
    op = await window.noctuaplan.connect()
    updateURLHints()
    try {
      var result = await op.backend('status', {}, { onProgress: function () {} })
      var data = result.data || {}
      fields.url.value = text(data.url)
      fields.branch.value = text(data.branch)
      fields.tag.value = text(data.tag)
      fields.path.value = text(data.path)
      fields.authorName.value = text(data.author_name)
      fields.authorEmail.value = text(data.author_email)
      setKeyState(!!data.has_key)
      statusLine.textContent = data.url ? 'Saved settings loaded. Credentials are asked only when needed.' : 'No saved settings yet.'
    } catch (error) {
      statusLine.textContent = 'Saved settings could not be loaded.'
      showError(error && error.message ? error.message : String(error))
    }
    updateURLHints()
    updatePushAvailability()
  }

  fields.url.addEventListener('input', function () {
    httpCredentials = null
    sshPassphrase = null
    clearConnection()
    fields.branch.value = ''
    fields.tag.value = ''
    updatePushAvailability()
    updateURLHints()
  })
  fields.branch.addEventListener('input', function () {
    if (fields.branch.value.trim()) fields.tag.value = ''
    updatePushAvailability()
  })
  fields.tag.addEventListener('input', function () {
    if (fields.tag.value.trim()) fields.branch.value = ''
    updatePushAvailability()
  })
  refSelect.addEventListener('change', function () {
    var selected = refSelect.value
    var separator = selected.indexOf(':')
    if (separator <= 0) return
    setRefSelection(selected.slice(0, separator), selected.slice(separator + 1))
    void reloadFiles()
  })
  connectButton.addEventListener('click', connectRepository)
  pullButton.addEventListener('click', pull)
  pushButton.addEventListener('click', push)
  forgetButton.addEventListener('click', forget)
  chooseKey.addEventListener('click', chooseKeyFile)
  keyFile.addEventListener('change', keyChosen)
  removeKey.addEventListener('click', removeStoredKey)
  start()
})()
