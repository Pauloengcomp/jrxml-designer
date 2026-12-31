// Estado e comandos do designer
function h(tag, props, ...children) {
  const el = document.createElement(tag);
  for (const [key, value] of Object.entries(props || {})) {
    if (value === undefined || value === null) continue;
    if (key.startsWith('on')) el.addEventListener(key.slice(2), value);
    else if (key === 'value') el.value = value;
    else el.setAttribute(key, value);
  }
  el.append(...children.filter((c) => c !== null && c !== undefined));
  return el;
}

(function () {
  const vscode = acquireVsCodeApi();
  const { get, kid, all, content, position, walk } = J;
  const saved = vscode.getState() || {};
  let seq = 0;
  let clipboard = [];

  const App = window.App = {
    draft: null, selection: [], ui: {},
    zoom: saved.zoom || 1, zoomed: !!saved.zoom, grid: saved.grid || false, snap: saved.snap ?? true, layout: saved.layout
  };
  const int = (v) => Math.round(Canvas.num(v));
  const persist = () => vscode.setState({ zoom: App.zoomed ? App.zoom : undefined, grid: App.grid, snap: App.snap, layout: App.layout });

  // crosstab aberto no editor de células, guardado pela ordem no relatório (os caminhos mudam a cada edição)
  let openIndex = null;
  Object.defineProperty(App, 'ct', { get: () => (openIndex === null ? undefined : C.list(App.draft.report)[openIndex]) });
  App.home = () => (App.ct || App.draft.report).path;

  function setCrosstab(index, selection) {
    openIndex = index;
    App.selection = selection;
    App.ui.crumb.hidden = index === null;
    Panels.palette();
    refresh();
    App.ui.scroll.scrollTo(0, 0);
  }
  App.openCrosstab = (path) => {
    const index = C.list(App.draft.report).findIndex((n) => n.path === path);
    if (index < 0) return;
    setCrosstab(index, [path]);
    App.status('Editando o crosstab. Esc volta ao relatório.');
    warnWidth();
  };
  App.closeCrosstab = () => App.ct && setCrosstab(null, [App.ct.path]);

  App.status = (text) => { App.ui.status.textContent = text; };

  function refresh() {
    Canvas.render();
    Panels.tree();
    Panels.highlight();
    Panels.properties();
  }

  App.select = (paths) => {
    App.selection = paths.filter((p) => App.draft.at(p));
    Canvas.selection();
    Panels.highlight();
    Panels.properties();
    const picked = Canvas.selected();
    if (picked.length === 1) {
      const i = picked[0];
      App.status(`${i.node.name}   x ${i.x - i.ox}  y ${i.y - i.oy}  largura ${i.w}  altura ${i.h}   |   ${i.band.label}`);
    } else App.status(picked.length ? `${picked.length} elementos` : '');
  };

  // cada commit vira uma única operação de desfazer
  function commit(change) {
    const before = App.draft.text;
    const next = new J.Draft(before);
    let picked;
    const single = () => C.list(App.draft.report).length === 1 && C.list(next.report).length === 1;
    const watched = App.ct ? openIndex : single() ? 0 : null;
    const grid = watched === null ? null : C.geometry(C.list(App.draft.report)[watched]);
    try {
      picked = change(next);
      if (grid && !next.fitted && next.text !== before && C.list(next.report)[watched]) C.refit(next, C.list(next.report)[watched].path, grid);
    } catch (e) { App.status(`Não foi possível alterar: ${e.message}`); return; }
    if (next.text === before) return;
    App.draft = next;
    if (Array.isArray(picked)) App.selection = picked;
    App.selection = App.selection.filter((p) => next.at(p));
    vscode.postMessage({ type: 'edit', before, seq: ++seq, ...J.patch(before, next.text) });
    refresh();
  }

  // na rota, '@re' é o reportElement e '#n' é o filho de índice n (ex.: um subreportParameter)
  App.resolve = (node, route) => (route ? route.split('/') : []).reduce(
    (n, part) => n && (part === '@re' ? S.reportElement(n) : part[0] === '#' ? n.kids[+part.slice(1)] : kid(n, part)), node);

  function ensureRoute(draft, path, route) {
    let at = path;
    for (const part of route ? route.split('/') : []) {
      const node = draft.at(at);
      if (part[0] === '#') at = node.kids[+part.slice(1)].path;
      else at = part === '@re' ? S.reportElement(node).path : draft.ensure(at, part, S.ORDER[node.name]?.concat(part) || [part]);
    }
    return at;
  }

  // paths mudam quando um nó anterior é criado: editar de baixo para cima
  const descending = (paths) => paths.slice().sort((a, b) => b.localeCompare(a, 'en', { numeric: true }));

  App.setProperty = (paths, p, value) => {
    const first = App.draft.at(paths[0]);
    if (p.attr === 'totalPosition') return commit((d) => {
      for (const path of paths) {
        const g = d.at(path);
        const change = () => C.setTotal(d, g.parent.path, C.axisOf(g), get(g, 'name'), value);
        if (C.axisOf(g) === 'x') C.relabel(d, g.parent.path, change);
        else change();
      }
    });
    if (p.attr === 'subDataset') return commit((d) => {
      const run = App.resolve(d.at(paths[0]), p.route);
      if (!value) return void (run && d.remove(run.path));
      const at = ensureRoute(d, paths[0], p.route);
      d.attr(at, 'subDataset', value);
      if (!kid(d.at(at), 'connectionExpression') && !kid(d.at(at), 'dataSourceExpression')) {
        d.body(d.ensure(at, 'connectionExpression', S.ORDER.datasetRun), '$P{REPORT_CONNECTION}');
      }
    });
    if (p.attr === 'class' && ['rowGroup', 'columnGroup', 'measure'].includes(first.name) && value) return commit((d) => {
      d.attr(ensureRoute(d, paths[0], p.route), 'class', value);
      // os campos que mostram esta variável precisam ter a mesma classe
      const names = first.name === 'measure' ? C.variables(first.parent).filter((v) => v.name === get(first, 'name') || v.name.startsWith(`${get(first, 'name')}_`) && v.total).map((v) => v.name) : [get(first, 'name')];
      const fix = [];
      if (S.TEXT_CLASSES.includes(value)) walk(d.at(first.parent.path), (n) => {
        const shown = n.name === 'textFieldExpression' && content(n).trim().match(/^\$V\{([^}]+)\}$/);
        if (shown && names.includes(shown[1])) fix.push(n.path);
      });
      fix.forEach((path) => d.attr(path, 'class', value));
    });
    if (p.attr === 'name' && paths.length === 1) {
      const node = App.draft.at(paths[0]);
      if (node.name !== 'jasperReport') return rename(node, value);
    }
    commit((d) => {
      for (const path of descending(paths)) {
        if (value === '' && !App.resolve(d.at(path), p.route)) continue;
        d.attr(ensureRoute(d, path, p.route), p.attr, value);
      }
      const page = ['pageWidth', 'leftMargin', 'rightMargin', 'columnCount', 'columnSpacing'];
      if (paths[0] === d.report.path && page.includes(p.attr)) {
        const n = (name, fallback) => int(get(d.report, name, fallback));
        const count = Math.max(1, n('columnCount', 1));
        const usable = n('pageWidth', 595) - n('leftMargin', 20) - n('rightMargin', 20) - (count - 1) * n('columnSpacing', 0);
        if (usable >= count) d.attr(d.report.path, 'columnWidth', Math.floor(usable / count));
      }
    });
  };

  function rename(node, name) {
    const old = get(node, 'name');
    const { path, name: kind } = node;
    if (!name || name === old) return Panels.properties();
    const inCrosstab = ['rowGroup', 'columnGroup', 'measure', 'crosstabParameter'].includes(kind);
    const peers = inCrosstab && kind !== 'crosstabParameter' ? C.taken(node.parent) : all(node.parent, kind).map((n) => get(n, 'name'));
    if (/[{}"<>]/.test(name) && inCrosstab) {
      Panels.properties();
      return App.status('O nome não pode ter { } " < >.');
    }
    if (peers.includes(name)) {
      Panels.properties();
      return App.status(`Já existe ${kind} com o nome ${name}.`);
    }
    if (inCrosstab) return commit((d) => C.rename(d, path, name));
    commit((d) => {
      d.attr(path, 'name', name);
      const letter = { field: 'F', parameter: 'P', variable: 'V' }[kind];
      const bodies = [];
      const attrs = [];
      // subDatasets têm campos, parâmetros e variáveis próprios
      const visit = (n) => {
        if (n.name === 'subDataset' && kind !== 'style') return;
        const text = content(n);
        let next = text;
        if (letter && !C.foreign(n)) {
          next = text.split(`$${letter}{${old}}`).join(`$${letter}{${name}}`);
          if (kind === 'parameter') next = next.split(`$P!{${old}}`).join(`$P!{${name}}`);
        }
        if (kind === 'group' && !C.foreign(n)) next = text.split(`$V{${old}_COUNT}`).join(`$V{${name}_COUNT}`);
        if (next !== text) bodies.push([n.path, next]);
        for (const [key, a] of Object.entries(n.attrs)) {
          const styleRef = kind === 'style' && key === 'style';
          const groupRef = kind === 'group' && ['resetGroup', 'incrementGroup', 'evaluationGroup', 'printWhenGroupChanges'].includes(key);
          if ((styleRef || groupRef) && a.value === old) attrs.push([n.path, key]);
        }
        n.kids.forEach(visit);
      };
      visit(d.report);
      for (const [at, next] of bodies) d.body(at, next);
      for (const [at, key] of attrs) d.attr(at, key, name);
    });
  }

  App.editBody = (path, p) => {
    const node = App.resolve(App.draft.at(path), p.route);
    const plain = !p.expression && ['Text', 'Query', 'Description'].includes(p.label);
    const opened = App.draft.text;
    Panels.dialog({
      scope: C.scope(App.draft.report, App.draft.at(path), p.route?.split('/').pop()),
      title: p.title || p.label, value: content(node), multiline: true, expression: !plain || p.label === 'Query',
      onSave: (value) => {
        if (App.draft.text !== opened) return App.status('O relatório mudou enquanto o diálogo estava aberto. Edite novamente.');
        if (value.replace(/\r/g, '') === content(node).replace(/\r/g, '')) return;
        commit((d) => {
          const target = App.resolve(d.at(path), p.route);
          if (!value.trim() && target && /printWhen|defaultValue|initialValue|Description|orderBy|comparator|incrementWhen/.test(target.name)) d.remove(target.path);
          else d.body(ensureRoute(d, path, p.route), value);
        });
      }
    });
  };

  App.edit = (path) => {
    const node = App.draft.at(path);
    if (node?.name === 'crosstab') return App.ct ? undefined : App.openCrosstab(path);
    const target = {
      staticText: ['Text', 'text'], textField: ['Text Field Expression', 'textFieldExpression'],
      image: ['Image Expression', 'imageExpression'], subreport: ['Subreport Expression', 'subreportExpression'],
      rowGroup: ['Bucket Expression', 'bucket/bucketExpression'], columnGroup: ['Bucket Expression', 'bucket/bucketExpression'],
      measure: ['Measure Expression', 'measureExpression'], crosstabParameter: ['Value Expression', 'parameterValueExpression']
    }[node?.name];
    if (target) App.editBody(path, { label: target[0], route: target[1] });
  };

  App.subreportParam = (path, index) => {
    const param = App.draft.at(path)?.kids[index];
    const name = get(param, 'name');
    return { label: name, title: `Parâmetro ${name}`, route: `#${index}/subreportParameterExpression`, expression: true };
  };

  App.editSubreportParam = (path, index) => App.editBody(path, App.subreportParam(path, index));

  App.addSubreportParam = (path) => Panels.dialog({
    title: 'Novo parâmetro do subreport: nome',
    onSave: (raw) => {
      const name = raw.trim();
      if (!name) return;
      if (/[{}"<>]/.test(name)) return App.status('O nome não pode ter { } " < >.');
      const sub = App.draft.at(path);
      if (all(sub, 'subreportParameter').some((n) => get(n, 'name') === name)) return App.status(`O subreport já tem o parâmetro ${name}.`);
      let added;
      commit((d) => {
        const node = d.at(path);
        added = d.insert(path, `<subreportParameter name="${J.attrText(name)}">\n\t<subreportParameterExpression><![CDATA[]]></subreportParameterExpression>\n</subreportParameter>`,
          position(node, 'subreportParameter', S.ORDER.subreport));
        return [path];
      });
      if (added) App.editSubreportParam(path, +added.split('.').pop());
    }
  });

  App.removeSubreportParam = (path, index) => commit((d) => {
    d.remove(`${path}.${index}`);
    return [path];
  });

  App.query = () => {
    const root = App.draft.report.path;
    App.editBody(root, { label: 'Query', route: 'queryString' });
  };

  // campos do conjunto de dados, como opções de formulário
  function fieldOptions(data) {
    return all(data, 'field').map((f) => ({ name: get(f, 'name'), cls: get(f, 'class', 'java.lang.String') }));
  }
  const pick = (fields, name) => fields.find((f) => f.name === name);
  const names = (fields) => fields.map((f) => f.name);
  const badName = (name) => /[{}"<>]/.test(name);

  const AUTO = 'Automático';
  const calculation = (value, field) => (value !== AUTO ? value : C.NUMERIC.includes(field.cls) ? 'Sum' : 'Count');
  function warnWidth() {
    if (!App.ct) return;
    const used = C.needed(App.ct);
    const width = int(get(kid(App.ct, 'reportElement'), 'width'));
    if (used > width) App.status(`Atenção: pode não caber na impressão. O recomendado é ${used} de largura, e o crosstab tem ${width}. Reduza colunas ou aumente o crosstab.`);
  }

  App.addGroup = (axis) => {
    const fields = fieldOptions(C.dataset(App.draft.report, App.ct));
    if (!fields.length) return App.status('O conjunto de dados do crosstab não tem fields.');
    Panels.form({
      title: axis === 'y' ? 'Novo subgrupo de linha' : 'Novo subgrupo de coluna',
      fields: [{ key: 'field', label: 'Campo', options: names(fields) }, { key: 'name', label: 'Nome (opcional)' }, { key: 'total', label: 'Com total', type: 'checkbox', value: true }],
      onSave: (v) => {
        if (badName(v.name)) return App.status('O nome não pode ter { } " < >.');
        const field = pick(fields, v.field);
        commit((d) => [C.addGroup(d, App.ct.path, axis, { name: C.unique(App.ct, v.name.trim() || field.name), expr: `$F{${field.name}}`, cls: field.cls, total: v.total, title: field.name })]);
        warnWidth();
      }
    });
  };

  App.addMeasure = () => {
    const fields = fieldOptions(C.dataset(App.draft.report, App.ct));
    if (!fields.length) return App.status('O conjunto de dados do crosstab não tem fields.');
    Panels.form({
      title: 'Nova medida',
      fields: [{ key: 'field', label: 'Campo', options: names(fields) }, { key: 'calculation', label: 'Cálculo', options: [AUTO, ...C.CALC] }, { key: 'name', label: 'Nome (opcional)' },
        { key: 'title', label: 'Título (opcional)' }, { key: 'show', label: 'Criar coluna nas células', type: 'checkbox', value: true }],
      onSave: (v) => {
        if (badName(v.name)) return App.status('O nome não pode ter { } " < >.');
        const field = pick(fields, v.field);
        const before = App.draft.text;
        const calc = calculation(v.calculation, field);
        const name = C.unique(App.ct, v.name.trim() || `${field.name}Measure`);
        commit((d) => {
          const { path } = App.ct;
          C.addMeasure(d, path, { name, expr: `$F{${field.name}}`, cls: field.cls, calculation: calc });
          if (v.show) C.addValue(d, path, { name, cls: C.measureClass(calc, field.cls), title: v.title.trim() || field.name });
          return [all(d.at(path), 'measure').pop().path];
        });
        if (App.draft.text === before) return;
        App.status(v.show ? 'Medida criada em todas as células.' : 'Medida criada. Arraste-a do inspector para as células.');
        warnWidth();
      }
    });
  };

  App.addCrosstabParam = () => Panels.dialog({
    title: 'Novo parâmetro do crosstab: nome',
    onSave: (raw) => {
      const name = raw.trim();
      if (!name) return;
      if (badName(name)) return App.status('O nome não pode ter { } " < >.');
      if (all(App.ct, 'crosstabParameter').some((n) => get(n, 'name') === name)) return App.status(`O crosstab já tem o parâmetro ${name}.`);
      commit((d) => [d.insert(App.ct.path, `<crosstabParameter name="${J.attrText(name)}">\n\t<parameterValueExpression><![CDATA[""]]></parameterValueExpression>\n</crosstabParameter>`,
        position(d.at(App.ct.path), 'crosstabParameter', S.ORDER.crosstab))]);
    }
  });

  App.moveGroup = (path, step) => commit((d) => {
    const node = d.at(path);
    if (node.name === 'rowGroup') return [C.moveGroup(d, path, step)];
    const name = get(node, 'name');
    C.relabel(d, App.ct.path, () => C.moveGroup(d, path, step));
    return [all(d.at(App.ct.path), 'columnGroup').find((g) => get(g, 'name') === name).path];
  });
  App.createCell = (key) => commit((d) => [C.ensureCell(d, App.ct.path, key)]);

  App.trackSize = (track, wanted) => {
    const min = C.minTrack(App.ct, track);
    const size = Math.max(min, wanted);
    if (wanted < min) App.status(`Tamanho mínimo: ${min}, por causa dos elementos.`);
    commit((d) => C.setTrack(d, App.ct.path, track, size));
    warnWidth();
  };

  function newCrosstab(data, host, p) {
    const report = App.draft.report;
    const main = '(consulta principal)';
    const sets = all(report, 'subDataset').map((s) => get(s, 'name'));
    const ask = (subDataset) => {
      const fields = fieldOptions(subDataset ? all(report, 'subDataset').find((s) => get(s, 'name') === subDataset) : report);
      if (!fields.length) return App.status('Crie os fields antes de inserir um crosstab.');
      const numeric = fields.find((f) => C.NUMERIC.includes(f.cls));
      const options = names(fields);
      const opened = App.draft.text;
      Panels.form({
        title: 'Novo crosstab',
        fields: [
          { key: 'rows', label: 'Linhas', hint: 'O primeiro é o grupo principal; os seguintes são subgrupos.', type: 'list', options: [options], value: [[options[0]]], min: 1 },
          { key: 'columns', label: 'Colunas', hint: 'Cada valor do campo vira uma coluna. Sem nenhum, ficam só as colunas de valores.', type: 'list', options: [options], value: options[1] ? [[options[1]]] : [], min: 0 },
          { key: 'measures', label: 'Valores', hint: 'Cada item vira uma coluna de valor.', type: 'list', options: [options, [AUTO, ...C.CALC]], value: [[(numeric || fields[0]).name, AUTO]], min: 1 },
          { key: 'total', label: 'Com totais', type: 'checkbox', value: true }],
        onSave: (v) => {
          if (App.draft.text !== opened) return App.status('O relatório mudou enquanto o diálogo estava aberto. Tente novamente.');
          let path;
          commit((d) => {
            const y = Math.max(0, Math.round(p.y - host.y));
            const made = C.build(d, host.node.path, { x: 0, y, w: host.w }, {
              subDataset, rows: v.rows.map(([f]) => pick(fields, f)), columns: v.columns.map(([f]) => pick(fields, f)),
              measures: v.measures.map(([f, calc]) => ({ field: pick(fields, f), calculation: calculation(calc, pick(fields, f)) })), total: v.total });
            if (host.node.name === 'band') grow(d, host.band, y + made.height);
            path = made.path;
            return [path];
          });
          if (path && App.draft.at(path)?.name === 'crosstab' && App.draft.text !== opened) App.openCrosstab(path);
        }
      });
    };
    if (!sets.length) return ask();
    Panels.form({ title: 'Novo crosstab: conjunto de dados', fields: [{ key: 'set', label: 'Dados', options: [main, ...sets] }], onSave: (v) => ask(v.set === main ? undefined : v.set) });
  }

  // uma banda cresce para caber o elemento; na célula do crosstab é o elemento que se ajusta
  const isHost = (node) => node.name === 'band' || node.name === 'cellContents';
  const grow = (d, band, bottom, path, trim) => {
    if (band?.key !== undefined) return void (path && C.clamp(d, path, band, trim));
    if (band && bottom > int(get(d.at(band.node.path), 'height', 0))) d.attr(band.node.path, 'height', bottom);
  };

  App.move = (items, dx, dy) => {
    if (!dx && !dy) return;
    commit((d) => {
      const transfers = [];
      for (const i of items) {
        const x = i.x + dx;
        const y = i.y + dy;
        const direct = isHost(i.parent);
        let to = direct ? Canvas.bandAt(y + Math.min(i.h / 2, 5), x + Math.min(i.w / 2, 5)) || i.band : i.band;
        if (to.missing) {
          App.status('Esta célula ainda não existe. Dê duplo clique nela para criar.');
          to = i.band;
        }
        const re = S.reportElement(d.at(i.node.path)).path;
        const changed = direct && to !== i.band;
        const left = Math.max(0, x - (changed ? to.x : i.ox));
        const top = Math.max(0, y - (changed ? to.y : i.oy));
        d.attr(re, 'x', left);
        d.attr(re, 'y', top);
        if (direct) grow(d, to, top + i.h, i.node.path);
        if (changed) transfers.push({ from: i.node.path, to: to.node.path });
      }
      if (!transfers.length) return items.map((i) => i.node.path);
      return relocate(d, transfers);
    });
  };

  // marca os nós para achá-los depois que os índices mudarem
  function relocate(d, transfers) {
    const mark = 'designerMove';
    const bands = [...new Set(transfers.map((t) => t.to))];
    const jobs = transfers.map((t) => ({ xml: d.source(t.from), band: bands.indexOf(t.to) }));
    bands.forEach((path, i) => d.attr(path, mark, i));
    descending(transfers.map((t) => t.from)).forEach((path) => d.remove(path));
    const find = (value) => {
      let found;
      walk(d.report, (n) => { if (get(n, mark) === String(value)) found = n.path; });
      return found;
    };
    const added = jobs.map((job) => d.insert(find(job.band), job.xml));
    bands.forEach((_, i) => d.attr(find(i), mark, ''));
    return added;
  }

  App.resize = (item, r) => commit((d) => {
    const re = S.reportElement(d.at(item.node.path)).path;
    const x = Math.max(0, r.x - item.ox);
    const y = Math.max(0, r.y - item.oy);
    for (const [key, value] of Object.entries({ x, y, width: r.w, height: r.h })) d.attr(re, key, value);
    if (isHost(item.parent)) grow(d, item.band, y + r.h, item.node.path, true);
  });

  App.bandHeight = (band, height) => {
    const used = Canvas.layout.items.filter((i) => i.parent === band.node).reduce((max, i) => Math.max(max, i.y + i.h - band.y), 0);
    if (height < used) App.status(`Altura mínima desta banda: ${used}, por causa dos elementos.`);
    commit((d) => {
      d.attr(band.node.path, 'height', Math.max(height, used));
      return [band.node.path];
    });
  };

  const BANNED = ['subreport', 'break', 'crosstab', 'page', 'total'];
  App.allowed = (type) => !App.ct || !BANNED.includes(type);

  App.add = (data, host, p) => {
    const size = S.PALETTE.find((t) => t[0] === data.type);
    if (!size) return;
    if (App.ct && (BANNED.includes(data.type) || /\$F\{/.test(data.expr || ''))) return App.status('Células de crosstab aceitam só textos, imagens, formas e as variáveis do próprio crosstab.');
    if (data.type === 'crosstab') return newCrosstab(data, host, p);
    const w = Math.min(size[3], host.w);
    const x = Math.max(0, Math.min(Math.round(p.x - host.x), host.w - w));
    const y = Math.max(0, Math.round(p.y - host.y));
    commit((d) => {
      const into = host.missing ? C.ensureCell(d, App.ct.path, host.key) : host.node.path;
      const path = d.insert(into, S.create(data.type, { x, y, w, h: size[4] }, data));
      if (isHost(host.node)) grow(d, host.band, y + size[4], path);
      // como no iReport: campo solto no detail ganha título no columnHeader
      if (data.label && host.node.parent?.name === 'detail') {
        const header = kid(kid(d.report, 'columnHeader'), 'band');
        if (header && int(get(header, 'height', 0)) > 0) {
          d.insert(header.path, S.create('staticText', { x, y: 0, w, h: Math.min(20, int(get(header, 'height'))) }, { text: data.label }));
        }
      }
      return [path];
    });
  };

  App.addToBand = (data) => {
    const b = Canvas.layout.bands.find((band) => App.selection.includes(band.node.path));
    if (b) App.add(data, { ...b, band: b }, { x: b.x, y: b.y });
    else App.status(`Selecione uma ${App.ct ? 'célula' : 'banda'} antes, ou arraste o item para ela.`);
  };

  App.addBand = (ownerPath, name) => commit((d) => {
    const owner = d.at(ownerPath);
    const order = S.ORDER[owner.name];
    const section = kid(owner, name);
    const repeats = ['detail', 'groupHeader', 'groupFooter'].includes(name);
    const empty = section && all(section, 'band').find((b) => !int(get(b, 'height', 0)));
    if (empty) { d.attr(empty.path, 'height', 50); return [empty.path]; }
    if (section && (repeats || !kid(section, 'band'))) return [d.insert(section.path, '<band height="50" splitType="Stretch"/>')];
    if (!section) return [`${d.insert(ownerPath, `<${name}>\n\t<band height="50" splitType="Stretch"/>\n</${name}>`, position(owner, name, order))}.0`];
  });

  App.declare = (kind) => Panels.dialog({
    title: `Novo ${kind}: nome`,
    onSave: (raw) => {
      const name = raw.trim();
      if (!name) return;
      if (/[{}"<>]/.test(name)) return App.status('O nome não pode ter { } " < >.');
      if (all(App.draft.report, kind).some((n) => get(n, 'name') === name)) return App.status(`O nome ${name} já existe.`);
      const n = `name="${J.attrText(name)}"`;
      const xml = {
        field: `<field ${n} class="java.lang.String"/>`,
        parameter: `<parameter ${n} class="java.lang.String"/>`,
        style: `<style ${n}/>`,
        variable: `<variable ${n} class="java.lang.String">\n\t<variableExpression><![CDATA[""]]></variableExpression>\n</variable>`,
        group: `<group ${n}>\n\t<groupExpression><![CDATA[""]]></groupExpression>\n\t<groupHeader>\n\t\t<band height="30"/>\n\t</groupHeader>\n\t<groupFooter>\n\t\t<band height="30"/>\n\t</groupFooter>\n</group>`
      }[kind];
      commit((d) => [d.insert(d.report.path, xml, position(d.report, kind, S.ORDER.jasperReport))]);
    }
  });

  function chosen() {
    return Canvas.selected().filter((i, _, list) => !list.some((o) => i.node.path.startsWith(`${o.node.path}.`)));
  }

  function remove() {
    if (App.ct) {
      const picked = App.selection.map((p) => App.draft.at(p));
      const parts = picked.filter((n) => ['rowGroup', 'columnGroup', 'measure', 'crosstabParameter', 'cellContents'].includes(n?.name));
      if (parts.length) {
        if (picked.length > 1) return App.status('Exclua um item do crosstab por vez.');
        return commit((d) => {
          const n = d.at(parts[0].path);
          if (n.name === 'cellContents') C.removeCell(d, n);
          else if (n.name === 'measure') C.removeMeasure(d, n.path);
          else if (n.name === 'columnGroup') C.relabel(d, n.parent.path, () => C.remove(d, d.at(n.parent.path).kids.find((k) => k.name === 'columnGroup' && get(k, 'name') === get(n, 'name')).path));
          else C.remove(d, n.path);
          return [App.ct.path];
        });
      }
      if (picked.includes(App.ct)) return App.status('Volte ao relatório para excluir o crosstab inteiro.');
    }
    const removable = ['band', 'field', 'parameter', 'variable', 'group', 'style', 'queryString'];
    const nodes = App.selection.map((p) => App.draft.at(p))
      .filter((n) => n && (removable.includes(n.name) || S.reportElement(n)))
      .filter((n, _, list) => !list.some((o) => n.path.startsWith(`${o.path}.`)));
    if (!nodes.length) return;
    for (const n of nodes) {
      const letter = { field: 'F', parameter: 'P', variable: 'V' }[n.name];
      const name = get(n, 'name');
      let used = false;
      if (letter || n.name === 'style') walk(App.draft.report, (x) => {
        if (x === n) return;
        if (letter ? content(x).includes(`$${letter}{${name}}`) : get(x, 'style') === name) used = true;
      });
      if (used) return App.status(`${name} ainda está em uso e não foi excluído.`);
    }
    commit((d) => {
      for (const path of descending(nodes.map((n) => n.path))) {
        const parent = d.at(path).parent;
        // seção sem banda não faz sentido: remove junto
        const whole = d.at(path).name === 'band' && parent.kids.length === 1;
        d.remove(whole ? parent.path : path);
      }
      return [];
    });
  }

  function copy() {
    const items = chosen().map((i) => ({ xml: App.draft.source(i.node.path) }));
    if (!items.length) return;
    clipboard = items;
    vscode.postMessage({ type: 'copy', items });
    App.status(`${items.length} elemento(s) copiado(s).`);
  }

  function paste(items = clipboard) {
    if (!items.length) return;
    const first = chosen()[0];
    const band = Canvas.layout.bands.find((b) => App.selection.includes(b.node.path));
    const parent = first?.parent || band?.node;
    if (!parent) return App.status(`Selecione a ${App.ct ? 'célula' : 'banda'} onde quer colar.`);
    if (App.ct && items.some(({ xml }) => C.FORBIDDEN.test(xml))) return App.status('Células de crosstab não aceitam subreport, gráfico, quebra nem outro crosstab.');
    commit((d) => items.map(({ xml }) => {
      const path = d.insert(parent.path, xml);
      const re = S.reportElement(d.at(path));
      const y = int(get(re, 'y', 0)) + (first ? 5 : 0);
      const bottom = y + int(get(re, 'height', 0));
      if (first) {
        const at = re.path;
        d.attr(at, 'x', int(get(re, 'x', 0)) + 5);
        d.attr(at, 'y', y);
      }
      if (isHost(parent)) grow(d, band || first.band, bottom, path);
      return path;
    }));
    if (App.ct && items.some(({ xml }) => /\$F\{/.test(xml))) App.status('Atenção: $F{} não funciona em células de crosstab. Troque por uma variável do crosstab.');
  }

  function arrange(kind) {
    const list = chosen();
    if (!list.length) return;
    const ref = list.length > 1 ? list[0] : isHost(list[0].parent) ? list[0].band : null;
    if (!ref) return;
    let targets = list.length > 1 ? list.slice(1) : list;
    const next = new Map();
    if (kind === 'dh' || kind === 'dv') {
      if (list.length < 3) return App.status('Selecione pelo menos 3 elementos para distribuir.');
      const [axis, size] = kind === 'dh' ? ['x', 'w'] : ['y', 'h'];
      const sorted = list.slice().sort((a, b) => a[axis] - b[axis]);
      const last = sorted[sorted.length - 1];
      const gap = (last[axis] + last[size] - sorted[0][axis] - sorted.reduce((t, i) => t + i[size], 0)) / (sorted.length - 1);
      let at = sorted[0][axis];
      for (const i of sorted) { next.set(i, { [axis]: Math.round(at) }); at += i[size] + gap; }
      targets = sorted;
    } else {
      for (const i of targets) next.set(i, {
        left: { x: ref.x }, center: { x: Math.round(ref.x + (ref.w - i.w) / 2) }, right: { x: ref.x + ref.w - i.w },
        top: { y: ref.y }, middle: { y: Math.round(ref.y + (ref.h - i.h) / 2) }, bottom: { y: ref.y + ref.h - i.h },
        width: { w: ref.w }, height: { h: ref.h }
      }[kind]);
    }
    commit((d) => {
      for (const i of targets) {
        const v = next.get(i);
        const re = S.reportElement(d.at(i.node.path)).path;
        if ('x' in v) d.attr(re, 'x', Math.max(0, v.x - i.ox));
        if ('y' in v) d.attr(re, 'y', Math.max(0, v.y - i.oy));
        if ('w' in v) d.attr(re, 'width', v.w);
        if ('h' in v) d.attr(re, 'height', v.h);
        if (isHost(i.parent)) grow(d, i.band, Math.max(0, (v.y ?? i.y) - i.oy) + (v.h ?? i.h), i.node.path);
      }
    });
  }

  function layer(front) {
    const list = chosen();
    if (list.length !== 1) return App.status('Selecione um único elemento.');
    const { node } = list[0];
    commit((d) => {
      const parent = d.at(node.parent.path);
      const first = parent.kids.indexOf(S.elements(parent)[0]);
      const xml = d.source(node.path);
      d.remove(node.path);
      return [d.insert(node.parent.path, xml, front ? Infinity : first)];
    });
  }

  function nudge(dx, dy, resize) {
    const list = chosen();
    if (!list.length) return;
    commit((d) => {
      for (const i of list) {
        const re = S.reportElement(d.at(i.node.path)).path;
        const x = Math.max(0, i.x - i.ox + (resize ? 0 : dx));
        const y = Math.max(0, i.y - i.oy + (resize ? 0 : dy));
        const height = Math.max(1, i.h + (resize ? dy : 0));
        if (dx) d.attr(re, resize ? 'width' : 'x', resize ? Math.max(1, i.w + dx) : x);
        if (dy) d.attr(re, resize ? 'height' : 'y', resize ? height : y);
        if (isHost(i.parent)) grow(d, i.band, y + height, i.node.path, resize);
      }
    });
  }

  function zoom(value) {
    App.zoomed = true;
    App.zoom = Math.min(4, Math.max(0.25, value));
    App.ui.zoom.textContent = `${Math.round(App.zoom * 100)}%`;
    persist();
    if (App.draft) Canvas.render();
  }

  function keys(e) {
    const mod = e.ctrlKey || e.metaKey;
    const key = e.key.toLowerCase();
    if (mod && key === 's') {
      e.preventDefault();
      e.stopPropagation();
      // grava o campo em edição antes de salvar
      if (e.target.matches('input')) e.target.blur();
      vscode.postMessage({ type: 'save' });
      return;
    }
    if (!App.draft || e.target.closest('input, textarea, select, dialog')) return;
    const actions = { c: copy, v: () => paste(), x: () => { if (chosen().length) { copy(); remove(); } },
      d: () => paste(chosen().map((i) => ({ xml: App.draft.source(i.node.path) }))),
      a: () => App.select(Canvas.layout.items.map((i) => i.node.path)) };
    const arrows = { arrowleft: [-1, 0], arrowright: [1, 0], arrowup: [0, -1], arrowdown: [0, 1] };
    if (mod && actions[key]) actions[key]();
    else if (key === 'delete') remove();
    else if (key === 'f2' && App.selection.length === 1) App.edit(App.selection[0]);
    else if (key === 'escape') { if (App.ct && App.selection[0] === App.ct.path) App.closeCrosstab(); else App.select([App.home()]); }
    else if (arrows[key] && chosen().length) {
      const step = mod ? 10 : 1;
      nudge(arrows[key][0] * step, arrows[key][1] * step, e.shiftKey);
    } else return;
    e.preventDefault();
    e.stopPropagation();
  }

  function build() {
    const button = (label, title, run) => h('button', { title, onclick: run }, label);
    const sep = () => h('i', { class: 'sep' });
    const toggle = (label, key) => {
      const el = button(label, label, () => {
        App[key] = !App[key];
        el.classList.toggle('on', App[key]);
        persist();
        if (App.draft) Canvas.render();
      });
      el.classList.toggle('on', App[key]);
      return el;
    };
    const ui = App.ui;
    ui.zoom = h('span', { class: 'zoom' }, `${Math.round(App.zoom * 100)}%`);
    const align = [['⇤', 'Alinhar à esquerda', 'left'], ['↔', 'Centralizar na horizontal', 'center'], ['⇥', 'Alinhar à direita', 'right'],
      ['⤒', 'Alinhar no topo', 'top'], ['↕', 'Centralizar na vertical', 'middle'], ['⤓', 'Alinhar embaixo', 'bottom'],
      ['=L', 'Mesma largura', 'width'], ['=A', 'Mesma altura', 'height'], ['⋯', 'Distribuir na horizontal', 'dh'], ['⋮', 'Distribuir na vertical', 'dv']];
    ui.crumb = h('span', { class: 'crumb', hidden: '' },
      button('← Voltar ao relatório', 'Fechar o editor de crosstab (Esc)', () => App.closeCrosstab()),
      button('+ Linha', 'Novo grupo de linha', () => App.ct && App.addGroup('y')), button('+ Coluna', 'Novo grupo de coluna', () => App.ct && App.addGroup('x')),
      button('+ Medida', 'Nova medida', () => App.ct && App.addMeasure()), sep());
    const bar = h('nav', { class: 'toolbar' }, ui.crumb,
      button('↶', 'Desfazer (Ctrl+Z)', () => vscode.postMessage({ type: 'undo' })),
      button('↷', 'Refazer (Ctrl+Y)', () => vscode.postMessage({ type: 'redo' })), sep(),
      button('−', 'Menos zoom', () => zoom(App.zoom / 1.2)), ui.zoom, button('+', 'Mais zoom', () => zoom(App.zoom * 1.2)),
      button('Ajustar', 'Ajustar à largura', () => App.draft && zoom(Canvas.fit())), sep(),
      ...align.map(([label, title, kind]) => button(label, title, () => arrange(kind))), sep(),
      button('Frente', 'Trazer para frente', () => layer(true)), button('Trás', 'Enviar para trás', () => layer(false)), sep(),
      toggle('Grade', 'grid'), toggle('Encaixe', 'snap'), sep(),
      button('Query', 'Editar a consulta SQL', () => App.draft && App.query()),
      button('XML', 'Abrir o XML ao lado', () => vscode.postMessage({ type: 'xml', offset: App.draft?.at(App.selection[0] ?? '0')?.start })));

    ui.tree = h('div', { class: 'scroller tree' });
    ui.palette = h('div', { class: 'palette' });
    ui.props = h('div', { class: 'scroller props' });
    ui.paper = h('div', { class: 'paper' });
    ui.rulerX = h('canvas', { class: 'ruler-x' });
    ui.rulerY = h('canvas', { class: 'ruler-y' });
    ui.scroll = h('div', { class: 'stage', tabindex: '0' }, ui.paper);
    ui.status = h('footer', { class: 'status' });
    ui.error = h('div', { class: 'error', hidden: '' });
    const left = h('aside', { class: 'left' }, h('h2', {}, 'Report Inspector'), ui.tree);
    const right = h('aside', { class: 'right' }, h('h2', {}, 'Palette'), ui.palette, h('h2', {}, 'Properties'), ui.props);
    const center = h('main', {}, h('div', { class: 'corner' }), ui.rulerX, ui.rulerY, ui.scroll, ui.error);
    document.body.append(bar, h('div', { class: 'workspace' }, left, center, right), ui.status);

    Layout.setup({
      left, right,
      // a escolha feita nesta aba vale sobre a preferência geral
      initial: App.layout || JSON.parse(decodeURIComponent(document.body.dataset.layout)),
      save: (value) => {
        App.layout = value;
        persist();
        vscode.postMessage({ type: 'layout', value });
      }
    });
    Panels.palette();
    ui.scroll.addEventListener('pointerdown', Canvas.down);
    ui.scroll.addEventListener('dblclick', (e) => {
      // o primeiro clique redesenha as alças por cima do elemento
      const path = e.target.closest('.element')?.dataset.path || document.elementsFromPoint(e.clientX, e.clientY).find((el) => el.classList.contains('element'))?.dataset.path;
      if (path) return App.edit(path);
      const band = Canvas.layout.bands[e.target.closest('.band')?.dataset.index];
      if (band?.missing) App.createCell(band.key);
    });
    ui.scroll.addEventListener('dragover', (e) => e.preventDefault());
    ui.scroll.addEventListener('drop', Canvas.drop);
    ui.scroll.addEventListener('scroll', Canvas.rulers);
    ui.scroll.addEventListener('wheel', (e) => {
      if (!e.ctrlKey) return;
      e.preventDefault();
      zoom(App.zoom * (e.deltaY < 0 ? 1.1 : 1 / 1.1));
    }, { passive: false });
    new ResizeObserver(() => App.draft && Canvas.rulers()).observe(ui.scroll);
    addEventListener('keydown', keys, true);
  }

  function load(text) {
    try {
      const draft = new J.Draft(text);
      if (draft.report.kids.some((k) => k.name === 'element' || (k.name === 'query' && !k.kids.length))) {
        throw Error('O formato do JasperReports 7 não é suportado; use JRXML até a versão 6');
      }
      const first = !App.draft;
      // se a lista de crosstabs mudou por fora, o que estava aberto pode ser outro
      if (openIndex !== null && C.list(draft.report).length !== C.list(App.draft.report).length) {
        openIndex = null;
        App.ui.crumb.hidden = true;
        queueMicrotask(Panels.palette);
      }
      // um índice só continua válido se ainda apontar para o mesmo tipo de nó
      const kept = first ? [draft.report.path] : App.selection.filter((p) => draft.at(p) && draft.at(p).name === App.draft.at(p)?.name);
      App.draft = draft;
      App.selection = kept;
      App.ui.error.hidden = true;
      refresh();
      if (first && !saved.zoom) zoom(Math.min(1.5, Canvas.fit()));
    } catch (e) {
      App.ui.error.textContent = `${e.message}. Corrija pelo XML (ícone <> no alto da aba).`;
      App.ui.error.hidden = false;
    }
  }

  addEventListener('message', ({ data }) => {
    if (data.type === 'clipboard') clipboard = data.items;
    if (data.type !== 'document') return;
    if (data.force) seq = data.seq;
    else if (data.seq < seq) return; // resposta de uma edição já superada
    if (data.force || data.text !== App.draft?.text || !App.ui.error.hidden) load(data.text);
  });

  build();
  vscode.postMessage({ type: 'ready' });
})();
