(function () {
  'use strict'
  var init = null
  var hostOrigin = '*'
  var nextId = 0
  var pending = {}
  var api = null

  function send(message) {
    if (!init) return
    parent.postMessage(Object.assign({ noctuaplan: 1, plugin: init.plugin, nonce: init.nonce }, message), hostOrigin)
  }

  function rememberYaml(target, yaml) {
    if (api && api.project && typeof yaml === 'string') api.project = { slug: api.project.slug, yaml: yaml }
    return target
  }

  function request(type, payload, options) {
    return new Promise(function (resolve, reject) {
      if (!init) {
        reject(new Error('The plugin is not connected.'))
        return
      }
      var id = String(++nextId)
      pending[id] = { type: type, resolve: resolve, reject: reject, onProgress: options && options.onProgress }
      send(Object.assign({ type: type, id: id }, payload))
    })
  }

  window.addEventListener('message', function (event) {
    if (event.source !== parent) return
    var data = event.data
    if (!data || data.noctuaplan !== 1) return
    if (data.type === 'init') {
      if (init) return
      init = data
      hostOrigin = event.origin || '*'
      document.documentElement.dataset.theme = init.theme === 'light' ? 'light' : 'dark'
      api = {
        project: init.project || null,
        theme: init.theme,
        backend: function (action, params, options) {
          return request('call', { action: action, params: params || {} }, options)
        },
        propose: function (yaml, summary, options) {
          return request('propose', { yaml: yaml, summary: summary, allowNewProject: !!(options && options.allowNewProject) })
        },
        alert: function (title, message) {
          return request('alert', { title: title, message: message })
        },
        saveFile: function (file) {
          return request('files', { files: Array.isArray(file) ? file : [file] })
        },
        close: function (message) {
          send({ type: 'close', message: message })
        },
      }
      return
    }
    if (!init || typeof data.id !== 'string') return
    var item = pending[data.id]
    if (!item) return
    if (data.type === 'progress') {
      if (item.onProgress) item.onProgress(data.message || '', typeof data.percent === 'number' ? data.percent : undefined)
      return
    }
    if (data.type !== 'response') return
    delete pending[data.id]
    if (data.ok) {
      if (item.type === 'propose' && data.data && typeof data.data.yaml === 'string') rememberYaml(data.data, data.data.yaml)
      item.resolve(data.data)
    } else {
      rememberYaml(null, data.yaml)
      var failure = new Error(data.error || 'The request failed.')
      if (typeof data.yaml === 'string') failure.yaml = data.yaml
      if (typeof data.code === 'string') failure.code = data.code
      if (Object.prototype.hasOwnProperty.call(data, 'data')) failure.data = data.data
      item.reject(failure)
    }
  })

  window.noctuaplan = {
    connect: function () {
      return new Promise(function (resolve) {
        if (api) {
          resolve(api)
          return
        }
        var listener = function (event) {
          if (event.source !== parent || !event.data || event.data.noctuaplan !== 1 || event.data.type !== 'init' || !api) return
          window.removeEventListener('message', listener)
          resolve(api)
        }
        window.addEventListener('message', listener)
        parent.postMessage({ noctuaplan: 1, type: 'ready' }, '*')
      })
    },
  }
})()
