// Stands in for the extension APIs: runs the injected function inside the game iframe.
window.chrome = {
  tabs: { query: async () => [{ id: 1 }], create: async () => {} },
  runtime: { getURL: (p) => "/ext/" + p },
  scripting: {
    executeScript: async ({ target, func, args }) => {
      const w = parent.document.getElementById("game").contentWindow;
      const f = w.eval("(" + func.toString() + ")");
      const r = await f(...args);
      return [{ frameId: 0, result: JSON.parse(JSON.stringify(r)) }];
    },
  },
};
