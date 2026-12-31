// Regras do crosstab: geometria da grade, grupos, medidas, totais e nomes (JasperReports 4.0.2)
(function (global) {
  const node = typeof module === 'object';
  const J = node ? require('./model.js') : global.J;
  const S = node ? require('./schema.js') : global.S;
  const { get, kid, all, content, walk, position } = J;
  const int = (v, d = 0) => (v === '' || v == null || !Number.isFinite(+v) ? d : Math.round(+v));
  const AXES = {
    x: { group: 'columnGroup', size: 'width', total: 'columnTotalGroup', header: 'crosstabColumnHeader', totalHeader: 'crosstabTotalColumnHeader', headerSize: 'height' },
    y: { group: 'rowGroup', size: 'height', total: 'rowTotalGroup', header: 'crosstabRowHeader', totalHeader: 'crosstabTotalRowHeader', headerSize: 'width' }
  };
  const axisOf = (group) => (group.name === 'rowGroup' ? 'y' : 'x');
  // de baixo para cima, para que uma exclusão não desloque os próximos caminhos
  const descending = (paths) => paths.slice().sort((a, b) => b.localeCompare(a, 'en', { numeric: true }));
  const FORBIDDEN = /<(?:[\w.-]+:)?(subreport|crosstab|break|\w*Chart)[\s/>]/;
  const NUMERIC = ['Byte', 'Double', 'Float', 'Integer', 'Long', 'Short', 'Number'].map((x) => `java.lang.${x}`).concat('java.math.BigDecimal');
  const CALC = ['Nothing', 'Count', 'DistinctCount', 'Sum', 'Average', 'Lowest', 'Highest', 'StandardDeviation', 'Variance', 'First'];
  const NUMERIC_ONLY = ['Sum', 'Average', 'StandardDeviation', 'Variance'];

  function list(report) {
    const out = [];
    walk(report, (n) => { if (n.name === 'crosstab' && kid(n, 'reportElement')) out.push(n); });
    return out;
  }
  function up(n, name) {
    while (n && n.name !== name) n = n.parent;
    return n;
  }

  const cellAt = (ct, row, col) => all(ct, 'crosstabCell').filter((c) => get(c, 'rowTotalGroup') === row && get(c, 'columnTotalGroup') === col).pop();

  // tamanho da linha ou coluna de dados; sem valor próprio, herda o da célula de detalhe
  function trackSize(ct, axis, name) {
    const a = AXES[axis];
    const cross = AXES[axis === 'x' ? 'y' : 'x'].total;
    const of = (track) => {
      const cells = all(ct, 'crosstabCell').filter((c) => get(c, a.total) === track && get(c, a.size) !== '');
      return cells.find((c) => !get(c, cross)) || cells[0];
    };
    return int(get(of(name) || of(''), a.size));
  }

  // Posições de todas as células. O nó é undefined quando a célula não existe no XML.
  function geometry(ct) {
    const groups = { x: all(ct, 'columnGroup'), y: all(ct, 'rowGroup') };
    const names = { x: groups.x.map((g) => get(g, 'name')), y: groups.y.map((g) => get(g, 'name')) };
    const sequence = (axis, from) => {
      if (from >= groups[axis].length) return [''];
      const inner = sequence(axis, from + 1);
      const at = get(groups[axis][from], 'totalPosition', 'None');
      return at === 'Start' ? [names[axis][from], ...inner] : at === 'End' ? [...inner, names[axis][from]] : inner;
    };
    const tracks = [];
    const data = { x: {}, y: {} };
    const heads = { x: [], y: [] };
    const total = {};
    for (const axis of ['x', 'y']) {
      const other = axis === 'x' ? 'y' : 'x';
      let at = 0;
      const push = (kind, name, size) => {
        const t = { axis, kind, name, at, size, index: tracks.length };
        tracks.push(t);
        at += size;
        return t;
      };
      // a largura dos rowGroups forma as primeiras colunas; a altura dos columnGroups, as primeiras linhas
      groups[other].forEach((g, i) => { heads[other][i] = push('group', names[other][i], int(get(g, AXES[other].headerSize))); });
      total[`head${axis}`] = at;
      sequence(axis, 0).forEach((name) => { data[axis][name] = push('cell', name, trackSize(ct, axis, name)); });
      total[axis] = at;
    }
    const cells = [];
    const add = (kind, a, b, label, owner, x, y, w, h, own) => {
      const c = { key: [kind, a, b].join('\u0001'), kind, a, b, label, owner, node: kid(owner, 'cellContents'), x, y, w, h, tracks: own };
      cells.push(c);
    };
    add('header', '', '', 'Cabeçalho do crosstab', kid(ct, 'crosstabHeaderCell'), 0, 0, total.headx, total.heady, []);
    for (const axis of ['x', 'y']) {
      const a = AXES[axis];
      const other = axis === 'x' ? 'y' : 'x';
      const place = (kind, i, owner, label, from, size, headFrom, headSize, own) => (axis === 'x'
        ? add(kind, axis, names[axis][i], label, owner, from, headFrom, size, headSize, own)
        : add(kind, axis, names[axis][i], label, owner, headFrom, from, headSize, size, own));
      groups[axis].forEach((g, i) => {
        const inner = sequence(axis, i + 1).map((n) => data[axis][n]);
        const head = heads[axis][i];
        const start = Math.min(...inner.map((t) => t.at));
        const kind = axis === 'x' ? 'coluna' : 'linha';
        place('group', i, kid(g, a.header), `${names[axis][i]}: cabeçalho de ${kind}`, start, inner.reduce((s, t) => s + t.size, 0), head.at, head.size, [head]);
        if (get(g, 'totalPosition', 'None') === 'None') return;
        const t = data[axis][names[axis][i]];
        place('total', i, kid(g, a.totalHeader), `${names[axis][i]}: cabeçalho do total`, t.at, t.size, head.at, total[`head${other}`] - head.at, [t]);
      });
    }
    for (const [row, r] of Object.entries(data.y)) for (const [col, c] of Object.entries(data.x)) {
      const label = !row && !col ? 'Detalhe' : [row && `total de ${row}`, col && `total de ${col}`].filter(Boolean).join(' × ');
      add('data', row, col, label, cellAt(ct, row, col), c.at, r.at, c.size, r.size, [c, r]);
    }
    const re = kid(ct, 'reportElement');
    const width = total.x;
    const height = total.y;
    add('empty', '', '', 'Quando não houver dados', kid(ct, 'whenNoDataCell'), 0, height + 30, int(get(re, 'width')), int(get(re, 'height')), []);
    return { cells, tracks, width, height };
  }

  // largura segura para imprimir: em grupos aninhados, o JasperReports 4.0.2 exige que detalhe e total caibam juntos
  function needed(ct) {
    if (get(ct, 'ignoreWidth') === 'true') return 0;
    const { tracks } = geometry(ct);
    const cols = tracks.filter((t) => t.axis === 'x');
    const heads = cols.filter((t) => t.kind === 'group').reduce((sum, t) => sum + t.size, 0);
    const size = (test) => Math.max(0, ...cols.filter((t) => t.kind === 'cell' && test(t)).map((t) => t.size));
    return heads + size((t) => !t.name) + size((t) => t.name);
  }

  function ensureCell(d, ctPath, key) {
    const cell = geometry(d.at(ctPath)).cells.find((c) => c.key === key);
    if (cell.node) return cell.node.path;
    let owner = cell.owner?.path;
    if (!owner) {
      const ct = d.at(ctPath);
      if (cell.kind === 'header') owner = d.ensure(ctPath, 'crosstabHeaderCell', S.ORDER.crosstab);
      else if (cell.kind === 'empty') owner = d.ensure(ctPath, 'whenNoDataCell', S.ORDER.crosstab);
      else if (cell.kind === 'data') {
        const attrs = [['width', cell.w], ['height', cell.h], ['rowTotalGroup', cell.a], ['columnTotalGroup', cell.b]]
          .filter(([, v]) => v !== '').map(([k, v]) => ` ${k}="${J.attrText(v)}"`).join('');
        owner = d.insert(ctPath, `<crosstabCell${attrs}/>`, position(ct, 'crosstabCell', S.ORDER.crosstab));
      } else {
        const a = AXES[cell.a];
        const group = all(ct, a.group).find((g) => get(g, 'name') === cell.b);
        owner = d.ensure(group.path, cell.kind === 'group' ? a.header : a.totalHeader, S.ORDER[a.group]);
      }
    }
    return d.ensure(owner, 'cellContents');
  }

  const DARK = '#D9E2EC';
  const TOTAL = '#E6E6E6';
  function write(d, path, box, type, options, { align = 'Left', bold } = {}) {
    const el = d.insert(path, S.create(type, box, options));
    const pad = d.ensure(el, 'box', S.ORDER[type]);
    d.attr(pad, 'leftPadding', 3);
    // o JasperReports 4.0.2 desloca o texto à direita pelo leftPadding; 6 deixa 3 de respiro
    d.attr(pad, 'rightPadding', 6);
    const text = kid(d.at(el), 'textElement').path;
    d.attr(text, 'textAlignment', align);
    d.attr(text, 'verticalAlignment', 'Middle');
    if (bold) d.attr(d.ensure(text, 'font', S.ORDER.textElement), 'isBold', 'true');
  }

  // cria a célula já com borda e um texto ocupando todo o espaço
  function fill(d, ctPath, key, type, options, { back, align = 'Left', bold } = {}) {
    const path = ensureCell(d, ctPath, key);
    const cell = geometry(d.at(ctPath)).cells.find((c) => c.key === key);
    const box = d.ensure(path, 'box', S.ORDER.cellContents);
    const pen = d.ensure(box, 'pen', S.ORDER.box);
    d.attr(pen, 'lineWidth', '0.5');
    d.attr(pen, 'lineColor', '#000000');
    if (back) { d.attr(path, 'backcolor', back); d.attr(path, 'mode', 'Opaque'); }
    write(d, path, { x: 0, y: 0, w: cell.w, h: cell.h }, type, options, { align, bold });
  }
  const keyOf = (...parts) => parts.join('\u0001');

  function setTotal(d, ctPath, axis, name, value) {
    const a = AXES[axis];
    const group = () => all(d.at(ctPath), a.group).find((g) => get(g, 'name') === name);
    d.attr(group().path, 'totalPosition', value);
    if (!value || value === 'None') return;
    const other = axis === 'x' ? 'y' : 'x';
    const pair = (own, cross) => (axis === 'y' ? [own, cross] : [cross, own]);
    const crossing = geometry(d.at(ctPath)).tracks.filter((t) => t.axis === other && t.kind === 'cell').map((t) => t.name);
    for (const cross of crossing) {
      const ct = d.at(ctPath);
      if (cellAt(ct, ...pair(name, cross))) continue;
      const base = cellAt(ct, ...pair('', cross)) || cellAt(ct, '', '');
      if (!base) continue;
      const own = trackSize(ct, axis, name);
      const size = trackSize(ct, other, cross);
      const at = d.insert(ctPath, d.source(base.path), position(ct, 'crosstabCell', S.ORDER.crosstab));
      d.attr(at, a.total, name);
      d.attr(at, AXES[other].total, cross);
      d.attr(at, a.size, own);
      d.attr(at, AXES[other].size, size);
      const inner = kid(d.at(at), 'cellContents');
      if (inner) { d.attr(inner.path, 'backcolor', TOTAL); d.attr(inner.path, 'mode', 'Opaque'); }
    }
    if (!kid(kid(group(), a.totalHeader), 'cellContents')) {
      fill(d, ctPath, keyOf('total', axis, name), 'staticText', { text: `Total ${/^\s*\$F\{([^}]+)\}\s*$/.exec(content(kid(kid(group(), 'bucket'), 'bucketExpression')))?.[1] ?? name}` }, { back: TOTAL, bold: true });
    }
  }

  function taken(ct) {
    return ['rowGroup', 'columnGroup', 'measure'].flatMap((k) => all(ct, k).map((n) => get(n, 'name'))).concat('ROW_COUNT', 'COLUMN_COUNT');
  }
  function unique(ct, wanted) {
    const used = taken(ct);
    let name = wanted;
    for (let i = 2; used.includes(name); i++) name = `${wanted}_${i}`;
    return name;
  }

  const groupOf = (ct, axis, name) => all(ct, AXES[axis].group).find((g) => get(g, 'name') === name);
  const innermost = (ct) => all(ct, 'columnGroup').pop();
  const cellBy = (grid, ...key) => grid.cells.find((c) => c.key === keyOf(...key));
  const direct = (cell, tag) => (cell?.node ? S.elements(cell.node).filter((e) => !tag || e.name === tag) : []);

  // Títulos dos valores: textos fixos no pé do cabeçalho da coluna mais interna, alinhados aos campos do detalhe
  function titleRow(ct) {
    const grid = geometry(ct);
    const cell = cellBy(grid, 'group', 'x', get(innermost(ct), 'name'));
    const values = direct(cellBy(grid, 'data', '', ''), 'textField').map(rect);
    const items = direct(cell, 'staticText').filter((e) => { const r = rect(e); return r.h > 0 && r.y + r.h === cell.h; });
    if (!items.length || !values.length || direct(cell, 'textField').some((e) => rect(e).y + rect(e).h === cell.h)) return null;
    const rects = items.map(rect);
    if (!rects.every((r) => r.h === rects[0].h && values.some((v) => v.x === r.x))) return null;
    return { h: rects[0].h, alone: rects[0].y === 0, paths: items.map((e) => e.path) };
  }
  const titlesIn = (cell, h) => direct(cell, 'staticText').filter((e) => { const r = rect(e); return r.h === h && r.y > 0 && r.y + r.h === cell.h; });
  const totalHeads = (grid) => grid.cells.filter((c) => c.kind === 'total' && c.a === 'x' && c.node && c.w > 0);

  function growTitles(d, ctPath, h) {
    const before = geometry(d.at(ctPath));
    const name = get(innermost(d.at(ctPath)), 'name');
    const track = before.tracks.find((t) => t.axis === 'y' && t.kind === 'group' && t.name === name);
    setTrack(d, ctPath, track, track.size + h);
    return before;
  }

  // Mexe nos grupos de coluna sem perder os títulos: tira a faixa, faz a mudança e a recoloca no novo grupo interno
  function relabel(d, ctPath, change) {
    const row = titleRow(d.at(ctPath));
    const step = (run, stretch) => { const before = geometry(d.at(ctPath)); run(); refit(d, ctPath, before, stretch); };
    d.fitted = true;
    if (!row) return step(change);
    const old = geometry(d.at(ctPath));
    const constant = row.alone ? get(innermost(d.at(ctPath)), 'name') : null;
    const items = row.paths.map((p) => ({ xml: d.source(p) }));
    const had = new Set(totalHeads(old).filter((c) => titlesIn(c, row.h).length).map((c) => c.key));
    const known = new Set(old.cells.map((c) => c.key));
    const count = all(d.at(ctPath), 'columnGroup').length;
    if (row.alone) {
      step(change);
      // a coluna fixa só existia para segurar os títulos: sai quando entra uma coluna de verdade
      const now = all(d.at(ctPath), 'columnGroup');
      const fixed = groupOf(d.at(ctPath), 'x', constant);
      if (now.length <= count || !fixed || get(innermost(d.at(ctPath)), 'name') === constant || !/^\s*"[^"]*"\s*$/.test(content(kid(kid(fixed, 'bucket'), 'bucketExpression')))) return;
      step(() => remove(d, fixed.path));
    } else {
      const doomed = row.paths.concat(totalHeads(old).flatMap((c) => titlesIn(c, row.h).map((e) => e.path)));
      step(() => {
        descending(doomed).forEach((p) => d.remove(p));
        const track = old.tracks.find((t) => t.axis === 'y' && t.kind === 'group' && t.name === get(innermost(d.at(ctPath)), 'name'));
        setTrack(d, ctPath, track, track.size - row.h);
      });
      step(change);
    }
    const wanted = (c) => c.node && c.w > 0 && ((c.kind === 'group' && c.a === 'x' && c.b === get(innermost(d.at(ctPath)), 'name'))
      || (c.kind === 'total' && c.a === 'x' && (had.has(c.key) || !known.has(c.key))));
    const before = growTitles(d, ctPath, row.h);
    refit(d, ctPath, before, (c, axis) => axis === 'x' || !wanted(c));
    for (const key of geometry(d.at(ctPath)).cells.filter(wanted).map((c) => c.key)) {
      const cell = geometry(d.at(ctPath)).cells.find((c) => c.key === key);
      if (titlesIn(cell, row.h).length) continue;
      for (const { xml } of items) {
        const at = d.insert(cell.node.path, xml);
        d.attr(rect(d.at(at)).re, 'y', cell.h - row.h);
        clamp(d, at, cell);
      }
    }
  }

  function addGroup(d, ctPath, axis, options) {
    const { name, expr, cls, total, title, fixed } = options;
    const a = AXES[axis];
    const run = () => {
      const xml = `<${a.group} name="${J.attrText(name)}" ${a.headerSize}="${axis === 'x' ? 20 : 100}">\n\t<bucket>\n\t\t<bucketExpression class="${J.attrText(cls)}">${J.cdata(expr)}</bucketExpression>\n\t</bucket>\n</${a.group}>`;
      d.insert(ctPath, xml, position(d.at(ctPath), a.group, S.ORDER.crosstab));
      const style = { back: DARK, align: fixed ? 'Right' : axis === 'x' ? 'Center' : 'Left', bold: !!fixed };
      if (fixed) fill(d, ctPath, keyOf('group', axis, name), 'staticText', { text: fixed }, style);
      else fill(d, ctPath, keyOf('group', axis, name), 'textField', { expr: `$V{${name}}`, cls }, style);
      if (total) setTotal(d, ctPath, axis, name, 'End');
    };
    if (axis === 'x') relabel(d, ctPath, run);
    else {
      const before = geometry(d.at(ctPath));
      const corner = cellBy(before, 'header', '', '');
      const heads = before.tracks.filter((t) => t.axis === 'x' && t.kind === 'group');
      const texts = direct(corner);
      // canto com um título por grupo de linha: o novo grupo ganha o dele
      const titled = title && heads.length > 0 && texts.length === heads.length && texts.every((e, i) => e.name === 'staticText' && rect(e).x === heads[i].at && rect(e).w === heads[i].size);
      run();
      refit(d, ctPath, before, (c, along) => !(titled && c.kind === 'header' && along === 'x'));
      if (titled) {
        const cell = cellBy(geometry(d.at(ctPath)), 'header', '', '');
        const at = d.insert(cell.node.path, d.source(direct(cell).pop().path));
        const re = rect(d.at(at)).re;
        d.attr(re, 'x', corner.w);
        d.attr(re, 'width', cell.w - corner.w);
        d.body(kid(d.at(at), 'text').path, title);
      }
      d.fitted = true;
    }
    return groupOf(d.at(ctPath), axis, name).path;
  }

  const measureClass = (calculation, cls) => (['Count', 'DistinctCount'].includes(calculation) ? 'java.lang.Integer' : cls);
  function addMeasure(d, ctPath, { name, expr, cls, calculation }) {
    if (NUMERIC_ONLY.includes(calculation) && !NUMERIC.includes(cls)) throw Error(`o cálculo ${calculation} exige um campo numérico, e este é ${cls}`);
    return d.insert(ctPath, `<measure name="${J.attrText(name)}" class="${J.attrText(measureClass(calculation, cls))}" calculation="${calculation}">\n\t<measureExpression>${J.cdata(expr)}</measureExpression>\n</measure>`,
      position(d.at(ctPath), 'measure', S.ORDER.crosstab));
  }

  const plainTitle = (el) => {
    const v = content(kid(el, 'textFieldExpression')).match(/\$V\{([^}]+)\}/);
    return v ? v[1].replace(/Measure(_\d+)?$/, '') : 'Valor';
  };

  // mostra a medida como mais uma coluna de valor em todas as células de dados, com título no cabeçalho
  function addValue(d, ctPath, { name, cls, title }) {
    const grid = geometry(d.at(ctPath));
    const values = direct(cellBy(grid, 'data', '', ''), 'textField');
    const expression = { expr: `$V{${name}}`, cls };
    d.fitted = true;
    if (!values.length) return fill(d, ctPath, keyOf('data', '', ''), 'textField', expression, { align: 'Right' });
    const width = Math.max(40, rect(values[values.length - 1]).w);
    let row = titleRow(d.at(ctPath));
    const inner = keyOf('group', 'x', get(innermost(d.at(ctPath)), 'name'));
    let targets;
    if (row) {
      targets = new Set([inner, ...totalHeads(grid).filter((c) => titlesIn(c, row.h).length).map((c) => c.key)]);
    } else {
      row = { h: 20 };
      const old = values.map((e) => ({ ...rect(e), title: plainTitle(e) }));
      targets = new Set([inner, ...totalHeads(grid).map((c) => c.key)]);
      const before = growTitles(d, ctPath, row.h);
      refit(d, ctPath, before, (c, axis) => axis === 'x' || !targets.has(c.key));
      for (const key of targets) for (const v of old) {
        const cell = geometry(d.at(ctPath)).cells.find((c) => c.key === key);
        write(d, ensureCell(d, ctPath, key), { x: Math.min(v.x, cell.w - 1), y: cell.h - row.h, w: Math.min(v.w, cell.w - v.x), h: row.h }, 'staticText', { text: v.title }, { align: 'Right', bold: true });
      }
    }
    const before = geometry(d.at(ctPath));
    const isTitle = (c, r) => targets.has(c.key) && r.h === row.h && r.y + r.h === c.h;
    for (const t of before.tracks) {
      const sized = t.axis === 'x' && t.kind === 'cell' && t.size > 0
        && all(d.at(ctPath), 'crosstabCell').some((c) => get(c, 'columnTotalGroup') === t.name && get(c, 'width') !== '');
      if (sized) setTrack(d, ctPath, t, t.size + width);
    }
    refit(d, ctPath, before, (c, axis, r) => axis === 'y' || (c.kind !== 'data' && !isTitle(c, r)));
    for (const prev of before.cells) {
      if (!prev.node || (prev.kind !== 'data' && !targets.has(prev.key)) || !prev.w) continue;
      const cell = geometry(d.at(ctPath)).cells.find((c) => c.key === prev.key);
      const data = cell.kind === 'data';
      const model = data ? direct(cell, 'textField').pop() : direct(cell, 'staticText').filter((e) => isTitle(cell, rect(e))).pop();
      if (cell.w <= prev.w || (!model && direct(cell).length)) continue;
      if (!model) {
        write(d, cell.node.path, { x: prev.w, y: 0, w: width, h: cell.h }, 'textField', expression, { align: 'Right' });
        continue;
      }
      // copia a formatação do valor vizinho
      const at = d.insert(cell.node.path, d.source(model.path));
      const re = rect(d.at(at)).re;
      d.attr(re, 'x', prev.w);
      d.attr(re, 'width', cell.w - prev.w);
      d.attr(re, 'key', '');
      if (data) {
        const known = S.TEXT_CLASSES.includes(cls);
        const old = get(kid(model, 'textFieldExpression'), 'class');
        if (old !== cls) d.attr(at, 'pattern', '');
        const body = kid(d.at(at), 'textFieldExpression').path;
        d.attr(body, 'class', known ? cls : 'java.lang.String');
        d.body(body, known ? expression.expr : `String.valueOf(${expression.expr})`);
      } else d.body(kid(d.at(at), 'text').path, title);
    }
  }

  // exclui a medida e, se ela ocupava uma coluna de valor própria, fecha o espaço
  function removeMeasure(d, path) {
    const ctPath = d.at(path).parent.path;
    const ct = d.at(ctPath);
    const name = get(d.at(path), 'name');
    const own = (e) => new RegExp(`^\\s*\\$V\\{([^}]+)\\}\\s*$`).exec(content(kid(e, 'textFieldExpression')))?.[1] === name;
    const grid = geometry(ct);
    const values = direct(cellBy(grid, 'data', '', ''));
    const mine = values.filter((e) => e.name === 'textField' && own(e));
    const slot = mine.length === 1 ? rect(mine[0]) : null;
    const free = slot && values.length > 1 && values.every((e) => e === mine[0] || rect(e).x + rect(e).w <= slot.x || rect(e).x >= slot.x + slot.w);
    const row = titleRow(ct);
    remove(d, path);
    d.fitted = true;
    if (!free) return;
    const heads = row ? [cellBy(grid, 'group', 'x', get(innermost(ct), 'name')), ...totalHeads(grid)].map((c) => c.key) : [];
    const doomed = [];
    for (const c of geometry(d.at(ctPath)).cells) {
      if (c.kind !== 'data' && !heads.includes(c.key)) continue;
      const list = c.kind === 'data' ? direct(c) : direct(c, 'staticText').filter((e) => rect(e).h === row.h && rect(e).y + row.h === c.h);
      for (const e of list) {
        const r = rect(e);
        if (c.kind !== 'data' && r.x === slot.x) doomed.push(e.path);
        else if (r.x >= slot.x + slot.w) d.attr(r.re, 'x', r.x - slot.w);
      }
    }
    descending(doomed).forEach((p) => d.remove(p));
    const before = geometry(d.at(ctPath));
    for (const t of before.tracks) {
      const sized = t.axis === 'x' && t.kind === 'cell' && t.size > slot.w && all(d.at(ctPath), 'crosstabCell').some((c) => get(c, 'columnTotalGroup') === t.name && get(c, 'width') !== '');
      if (sized) setTrack(d, ctPath, t, t.size - slot.w);
    }
    refit(d, ctPath, before);
  }

  // insere um crosstab completo; em `rows` e `columns` o primeiro campo é o grupo de fora e os demais, subgrupos
  function build(d, hostPath, { x, y, w }, { subDataset, rows, columns, measures, total }) {
    const run = subDataset ? `\n\t<crosstabDataset>\n\t\t<dataset>\n\t\t\t<datasetRun subDataset="${J.attrText(subDataset)}">\n\t\t\t\t<connectionExpression>${J.cdata('$P{REPORT_CONNECTION}')}</connectionExpression>\n\t\t\t</datasetRun>\n\t\t</dataset>\n\t</crosstabDataset>` : '';
    // o mesmo campo em dois valores: o cálculo diferencia os títulos
    const label = (m) => (measures.filter((o) => o.field.name === m.field.name).length > 1 ? `${m.field.name} (${m.calculation})` : m.field.name);
    // largura que comporta o maior título em negrito, sem passar do que o JasperReports consegue imprimir (ver needed)
    const room = Math.floor((w - 100 * rows.length) / ((columns.length && total ? 2 : 1) * measures.length));
    const width = Math.min(150, Math.max(40, room), Math.max(80, ...measures.map((m) => Math.ceil(label(m).length * 7) + 12)));
    const path = d.insert(hostPath, `<crosstab>\n\t<reportElement x="${x}" y="${y}" width="${w}" height="20"/>${run}\n\t<crosstabCell width="${width}" height="20"/>\n</crosstab>`);
    const named = (f, suffix = '') => unique(d.at(path), f.name + suffix);
    const expr = (f) => `$F{${f.name}}`;
    const made = { y: [], x: [] };
    // sem campo de coluna, um grupo de valor fixo sustenta as colunas de valores
    if (!columns.length) addGroup(d, path, 'x', { name: named({ name: 'VALORES' }), expr: '"VALORES"', cls: 'java.lang.String', fixed: label(measures[0]) });
    for (const f of columns) {
      const name = named(f);
      addGroup(d, path, 'x', { name, expr: expr(f), cls: f.cls });
      made.x.push(name);
    }
    for (const f of rows) {
      const name = named(f);
      addGroup(d, path, 'y', { name, expr: expr(f), cls: f.cls, title: f.name });
      if (!made.y.length) fill(d, path, keyOf('header', '', ''), 'staticText', { text: f.name }, { back: DARK, bold: true });
      made.y.push(name);
    }
    measures.forEach((m, i) => {
      const name = named(m.field, 'Measure');
      const cls = measureClass(m.calculation, m.field.cls);
      addMeasure(d, path, { name, expr: expr(m.field), cls: m.field.cls, calculation: m.calculation });
      if (i) return addValue(d, path, { name, cls, title: label(m) });
      fill(d, path, keyOf('data', '', ''), 'textField', { expr: `$V{${name}}`, cls }, { align: 'Right' });
      if (total) for (const axis of ['y', 'x']) for (const group of made[axis]) {
        const before = geometry(d.at(path));
        setTotal(d, path, axis, group, 'End');
        refit(d, path, before);
      }
    });
    const height = geometry(d.at(path)).height;
    d.attr(kid(d.at(path), 'reportElement').path, 'height', height);
    return { path, height };
  }

  // variáveis visíveis nas células, sempre na mesma ordem; `as` troca nomes para calcular uma renomeação
  function variables(ct, as = (n) => get(n, 'name')) {
    const rows = all(ct, 'rowGroup');
    const cols = all(ct, 'columnGroup');
    const out = [...rows, ...cols].map((g) => ({ name: as(g), cls: get(kid(kid(g, 'bucket'), 'bucketExpression'), 'class', 'java.lang.String'), node: g }));
    for (const m of all(ct, 'measure')) {
      const cls = get(m, 'class', 'java.lang.Object');
      out.push({ name: as(m), cls, node: m });
      for (const r of [null, ...rows]) for (const c of [null, ...cols]) {
        if (r || c) out.push({ name: [as(m), r && as(r), c && as(c), 'ALL'].filter(Boolean).join('_'), cls, total: true });
      }
    }
    return out;
  }

  // expressões avaliadas dentro do crosstab: enxergam só as variáveis e os parâmetros dele
  const inside = (n) => !!up(n, 'crosstab') && !!(up(n, 'cellContents') || up(n, 'orderByExpression'));

  // condições de estilo avaliadas nas células; `shared` indica estilo usado também fora deste crosstab
  function conditions(ct) {
    const report = up(ct, 'jasperReport');
    const styles = all(report, 'style');
    const uses = (root, skip) => {
      const found = new Set();
      const mark = (name) => {
        if (!name || found.has(name)) return;
        found.add(name);
        mark(get(styles.find((s) => get(s, 'name') === name), 'style'));
      };
      const visit = (n) => {
        if (n === skip || n.name === 'style') return;
        mark(get(n, 'style'));
        n.kids.forEach(visit);
      };
      visit(root);
      return found;
    };
    const here = uses(ct);
    const elsewhere = uses(report, ct);
    const out = [];
    for (const s of styles) {
      if (!here.has(get(s, 'name'))) continue;
      walk(s, (n) => { if (n.name === 'conditionExpression') out.push({ node: n, style: get(s, 'name'), shared: elsewhere.has(get(s, 'name')) }); });
    }
    return out;
  }

  function rename(d, path, name) {
    const n = d.at(path);
    const old = get(n, 'name');
    const ct = n.parent;
    const map = new Map();
    const letter = n.name === 'crosstabParameter' ? 'P' : 'V';
    if (letter === 'P') map.set(old, name);
    else {
      const next = variables(ct, (g) => (g === n ? name : get(g, 'name')));
      variables(ct).forEach((v, i) => map.set(v.name, next[i].name));
    }
    const bodies = [];
    const attrs = [];
    const swap = (text) => text.replace(/\$([PV])\{([^}]+)\}/g, (s, l, v) => (l === letter && map.has(v) ? `$${l}{${map.get(v)}}` : s));
    for (const c of conditions(ct)) {
      const text = content(c.node);
      if (swap(text) === text) continue;
      if (c.shared) throw Error(`o estilo ${c.style} usa ${old} e também é usado fora deste crosstab`);
      bodies.push([c.node.path, swap(text)]);
    }
    walk(ct, (k) => {
      const total = { rowGroup: 'rowTotalGroup', columnGroup: 'columnTotalGroup' }[n.name];
      if (total && k.name === 'crosstabCell' && get(k, total) === old) attrs.push([k.path, total]);
      if (!inside(k)) return;
      const text = content(k);
      const changed = swap(text);
      if (changed !== text) bodies.push([k.path, changed]);
    });
    d.attr(path, 'name', name);
    bodies.forEach(([at, text]) => d.body(at, text));
    attrs.forEach(([at, key]) => d.attr(at, key, name));
  }

  // exclui o item, as células de total do grupo e os campos que só mostram a variável dele
  function remove(d, path) {
    const n = d.at(path);
    const ct = n.parent;
    const name = get(n, 'name');
    const title = { rowGroup: 'um grupo de linha', columnGroup: 'um grupo de coluna', measure: 'uma medida' }[n.name];
    if (title && all(ct, n.name).length < 2) throw Error(`o crosstab precisa de pelo menos ${title}`);
    const letter = title ? 'V' : 'P';
    const gone = new Set([name]);
    if (title) {
      const marks = variables(ct, (g) => (g === n ? '\u0001' : get(g, 'name')));
      variables(ct).forEach((v, i) => { if (marks[i].name.includes('\u0001')) gone.add(v.name); });
    }
    const total = { rowGroup: 'rowTotalGroup', columnGroup: 'columnTotalGroup' }[n.name];
    const doomed = [path];
    if (total) all(ct, 'crosstabCell').forEach((c) => { if (get(c, total) === name) doomed.push(c.path); });
    const mentions = (text) => [...text.matchAll(/\$([PV])\{([^}]+)\}/g)].some(([, l, v]) => l === letter && gone.has(v));
    const styled = conditions(ct).find((c) => mentions(content(c.node)));
    if (styled) throw Error(`${name} ainda é usado no estilo ${styled.style}`);
    const visit = (k) => {
      if (doomed.includes(k.path)) return;
      if (inside(k)) {
        const text = content(k);
        if (mentions(text)) {
          if (letter === 'V' && k.name === 'textFieldExpression' && /^\s*\$V\{[^}]+\}\s*$/.test(text)) return void doomed.push(k.parent.path);
          throw Error(`${name} ainda é usado em ${text.trim().slice(0, 60)}`);
        }
      }
      k.kids.forEach(visit);
    };
    visit(ct);
    descending(doomed).forEach((p) => d.remove(p));
  }

  function removeCell(d, contents) {
    const owner = contents.parent;
    const keep = owner.name === 'crosstabCell' && !get(owner, 'rowTotalGroup') && !get(owner, 'columnTotalGroup');
    // cabeçalho e "sem dados" exigem cellContents no esquema; a célula base guarda o tamanho da grade
    d.remove(['crosstabHeaderCell', 'whenNoDataCell'].includes(owner.name) || (owner.name === 'crosstabCell' && !keep) ? owner.path : contents.path);
  }

  function moveGroup(d, path, step) {
    const n = d.at(path);
    const peers = all(n.parent, n.name);
    const other = peers[peers.indexOf(n) + step];
    if (!other) return path;
    const xml = d.source(path);
    const ct = n.parent.path;
    const target = n.parent.kids.indexOf(other);
    d.remove(path);
    return d.insert(ct, xml, target);
  }

  function setTrack(d, ctPath, track, size) {
    const ct = d.at(ctPath);
    if (track.kind === 'group') {
      const a = AXES[track.axis === 'x' ? 'y' : 'x'];
      return d.attr(all(ct, a.group).find((g) => get(g, 'name') === track.name).path, a.headerSize, size);
    }
    const a = AXES[track.axis];
    const cells = all(ct, 'crosstabCell').filter((c) => get(c, a.total) === track.name);
    if (!cells.length) throw Error('esta célula ainda herda o tamanho do detalhe; crie-a com duplo clique');
    const sized = cells.filter((c) => get(c, a.size) !== '');
    (sized.length ? sized : cells).map((c) => c.path).forEach((p) => d.attr(p, a.size, size));
  }

  const rect = (el) => {
    const re = S.reportElement(el);
    return { re: re.path, x: int(get(re, 'x')), y: int(get(re, 'y')), w: int(get(re, 'width')), h: int(get(re, 'height')) };
  };
  // o JasperReports recusa elemento que passa da célula
  function clamp(d, path, cell, trim) {
    const r = rect(d.at(path));
    for (const [at, size, attr] of [['x', 'w', 'width'], ['y', 'h', 'height']]) {
      let start = Math.max(0, r[at]);
      let length = Math.min(r[size], trim ? Math.max(1, cell[size] - start) : cell[size]);
      if (start + length > cell[size]) start = Math.max(0, cell[size] - length);
      if (start !== r[at]) d.attr(r.re, at, start);
      if (length !== r[size]) d.attr(r.re, attr, length);
    }
  }
  const fills = (r, cell) => ({ x: r.x === 0 && r.w >= cell.w, y: r.y === 0 && r.h >= cell.h });

  // menor tamanho da faixa sem cortar elementos; quem ocupa a célula inteira acompanha
  function minTrack(ct, track) {
    const [at, size] = track.axis === 'x' ? ['x', 'w'] : ['y', 'h'];
    let min = 1;
    for (const c of geometry(ct).cells) {
      if (!c.node || c.kind === 'empty' || c[at] > track.at || c[at] + c[size] < track.at + track.size) continue;
      for (const el of S.elements(c.node)) {
        const r = rect(el);
        if (!fills(r, c)[track.axis]) min = Math.max(min, track.size - (c[size] - r[at] - r[size]));
      }
    }
    return min;
  }

  // depois de mudar a grade, ajusta os elementos às células que mudaram de tamanho
  function refit(d, ctPath, before, stretch = () => true) {
    const old = new Map(before.cells.map((c) => [c.key, c]));
    for (const cell of geometry(d.at(ctPath)).cells) {
      const prev = old.get(cell.key);
      if (!cell.node || (prev && prev.w === cell.w && prev.h === cell.h)) continue;
      for (const path of S.elements(cell.node).map((e) => e.path)) {
        const r = rect(d.at(path));
        if (prev && fills(r, prev).x && stretch(prev, 'x', r)) d.attr(r.re, 'width', cell.w);
        if (prev && fills(r, prev).y && stretch(prev, 'y', r)) d.attr(r.re, 'height', cell.h);
        clamp(d, path, cell);
      }
    }
  }

  // conjunto de dados que alimenta o crosstab: o do relatório ou um subDataset
  function dataset(report, ct) {
    const run = kid(kid(kid(ct, 'crosstabDataset'), 'dataset'), 'datasetRun');
    return run ? all(report, 'subDataset').find((s) => get(s, 'name') === get(run, 'subDataset')) : report;
  }
  const FROM_DATA = ['bucketExpression', 'measureExpression', 'incrementWhenExpression'];
  // escopo de uma expressão: 'crosstab', um dataset (nó) ou o próprio relatório
  function scope(report, n, expression) {
    const ct = up(n, 'crosstab');
    if (!ct) return report;
    if (up(n, 'cellContents') || expression === 'orderByExpression') return ct;
    return FROM_DATA.includes(expression) ? dataset(report, ct) || report : report;
  }
  // true quando os nomes usados neste nó não são os do relatório principal
  function foreign(n) {
    const ct = up(n, 'crosstab');
    if (!ct) return false;
    return inside(n) || (FROM_DATA.includes(n.name) && !!kid(kid(kid(ct, 'crosstabDataset'), 'dataset'), 'datasetRun'));
  }

  const api = { AXES, CALC, NUMERIC, FORBIDDEN, axisOf, list, up, geometry, needed, ensureCell, setTotal, relabel, unique, taken, addGroup, addMeasure, addValue, measureClass, removeMeasure, build, variables, rename, remove, removeCell, moveGroup, setTrack, minTrack, clamp, refit, dataset, scope, foreign };
  if (node) module.exports = api;
  else global.C = api;
})(globalThis);
