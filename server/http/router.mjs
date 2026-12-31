function compilePattern(path) {
  const keys = []
  let source = ''
  let index = 0
  while (index < path.length) {
    const char = path[index]
    if (char === '*' && path[index - 1] === '/') {
      keys.push('rest')
      source = `${source.slice(0, -1)}(.*)`
      index += 1
      continue
    }
    if (char === ':') {
      const match = /^:([A-Za-z0-9_]+)/.exec(path.slice(index))
      if (match) {
        keys.push(match[1])
        source += '([^/]+)'
        index += match[0].length
        continue
      }
    }
    source += char.replace(/[.+?^${}()|[\]\\]/g, '\\$&')
    index += 1
  }
  const regex = new RegExp(`^${source}$`)
  return (pathname) => {
    const match = regex.exec(pathname)
    if (!match) return null
    const params = {}
    keys.forEach((key, position) => {
      params[key] = match[position + 1]
    })
    return params
  }
}

export function createRouter(routeEntries) {
  const routes = routeEntries.map((entry) => ({
    ...entry,
    match: compilePattern(entry.path),
  }))

  return function resolve(method, pathname) {
    const allowed = []
    for (const route of routes) {
      const params = route.match(pathname)
      if (!params) continue
      if (route.method === method) return { route, params }
      if (!allowed.includes(route.method)) allowed.push(route.method)
    }
    if (allowed.length > 0) return { allowedMethods: allowed }
    return null
  }
}
