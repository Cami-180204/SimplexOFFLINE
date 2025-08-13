
// ===== Utils =====
const Utils = (()=>{
  function toFixedSafe(x,d=8){ return (isFinite(x)? Number(Number(x).toPrecision(d)) : x); }
  function asNumber(x){ const n = Number(String(x).replace(/[^0-9\.\-e]/g,'')); return isNaN(n) ? null : n; }
  function max(a,b){ return a>b?a:b; }
  return { toFixedSafe, asNumber, max };
})();

// ===== Parser =====
const Parser = (()=>{
  const { asNumber } = Utils;

  function tokenizePairs(seq){
    const items = [];
    const parts = seq.replace(/,/g,' ').replace(/\s+y\s+|\s+and\s+/gi, ' ').trim().split(/\s+/);
    for (let i=0;i<parts.length-1;i++){
      const v = Number(parts[i].replace(/[^0-9.\-]/g,''));
      const nm = parts[i+1];
      if (!isNaN(v) && nm && !/^\d/.test(nm)){
        items.push({val:v, name:nm.toLowerCase()}); i++;
      }
    }
    if (items.length===0){
      const nums = parts.map(p=>Number(p.replace(/[^0-9.\-]/g,''))).filter(x=>!isNaN(x));
      return nums.map(v=>({val:v, name:null}));
    }
    return items;
  }

  function parseProblem(text){
    const raw = (text||'').replace(/\r/g,' ').replace(/\n/g,' ').replace(/\s+/g,' ').trim();
    const lower = raw.toLowerCase();
    let type = null;
    if (/\b(minimizar|minimice|minimize|min)\b/.test(lower)) type = 'min';
    if (/\b(maximizar|maximice|maximize|max)\b/.test(lower)) type = type || 'max';
    if (!type){
      if (/\b(utilidad|ganancia|beneficio|ingresos|rendimiento|profit|revenue|return)\b/.test(lower)) type = 'max';
      if (/\b(costo|coste|minimizar costo|minimize cost)\b/.test(lower)) type = type || 'min';
    }
    if (!type) type = 'max';

    // Variables heurísticas: letras mayúsculas antes de "acciones/unidades"
    let vars = [];
    const byToken = Array.from(raw.matchAll(/(?:^|\s)([A-Z]{1,3})\s+(?:acciones|unidades|units|modelos|estuches|piezas)\b/g)).map(m=>m[1]);
    if (byToken.length>=2){ byToken.forEach((v,i)=> vars.push({name:v, label:v, symbol:v})); }
    if (vars.length===0){
      const par = Array.from(raw.matchAll(/\(([A-Z])\)/g)).map(m=>m[1]);
      if (par.length>=2){ par.forEach((v,i)=> vars.push({name:v, label:v, symbol:v})); }
    }
    if (vars.length===0){ vars.push({name:'x1', label:'x1', symbol:'x1'}); vars.push({name:'x2', label:'x2', symbol:'x2'}); }

    // Objetivo: $x por acción -> coef
    const coeffs = new Array(vars.length).fill(0);
    const gainMatches = Array.from(lower.matchAll(/\$?\s*([0-9]+(?:\.[0-9]+)?)\s*(?:por\s+acción|por\s+unidad|utilidad|ganancia|rendimiento)/g)).map(m=>Number(m[1]));
    if (gainMatches.length >= vars.length){ for (let i=0;i<vars.length;i++) coeffs[i] = gainMatches[i]; }
    else { for (let i=0;i<vars.length;i++) coeffs[i] = 1; }

    const constraints = [];

    // Algebraicas explícitas
    let ineqRegex = /([0-9A-Za-z\*\s\+\-\.]+)\s*(<=|≤|>=|≥|=)\s*([0-9\.\,]+)/g;
    let mm;
    while((mm = ineqRegex.exec(raw)) !== null){
      const left = mm[1].trim(); const senseSym = mm[2]; const rhs = asNumber(mm[3]);
      const sense = (senseSym === '<='||senseSym==='≤') ? '<=' : (senseSym === '>='||senseSym==='≥') ? '>=' : '=';
      const coeffsRow = vars.map(()=>0);
      const termRegex = /([0-9\.]+)\s*(?:\*|x)?\s*([A-Za-z][A-Za-z0-9\._\-]*)/g;
      let t; while((t = termRegex.exec(left)) !== null){
        const val = Number(t[1]); const sym = t[2];
        let idx = vars.findIndex(v => (v.symbol||v.name).toLowerCase() === sym.toLowerCase());
        if (idx === -1) idx = vars.findIndex(v => v.name.toLowerCase() === sym.toLowerCase());
        if (idx === -1) idx = 0;
        coeffsRow[idx] += val;
      }
      constraints.push({coeffs: coeffsRow, sense, rhs, raw: mm[0]});
    }

    // Presupuesto: precios "se venden a $... por acción/unidad" + "tiene $... para ..."
    const priceRegex = /se\s+venden?\s+a\s*\$?\s*([0-9]+(?:\.[0-9]+)?)\s+por\s+(?:acción|unidad)/gi;
    const prices = Array.from(lower.matchAll(priceRegex)).map(m=>Number(m[1]));
    const budgetMatch = /tiene\s*\$?\s*([0-9\.\,]+)\s+para\s+(?:invertir|producir|gastar)/i.exec(raw);
    if (budgetMatch && prices.length>=vars.length){
      const budget = asNumber(budgetMatch[1]);
      const row = new Array(vars.length).fill(0); for (let i=0;i<vars.length;i++) row[i] = prices[i];
      constraints.push({coeffs: row, sense:'<=', rhs: budget, raw:'presupuesto'});
    }

    // Riesgo: "(a,b,...) máximo de N"
    const riskBlock = /riesgo[^\.]*?\(([^\)]+)\)[^\.]*?(?:máximo\s+de|no\s+más\s+de|a\s+lo\s+sumo)\s+([0-9\.\,]+)/i.exec(raw);
    if (riskBlock){
      const seq = riskBlock[1]; const rhs = asNumber(riskBlock[2]);
      const nums = Array.from(seq.matchAll(/([0-9]+(?:\.[0-9]+)?)/g)).map(m=>Number(m[1]));
      if (nums.length>=vars.length){
        const row = new Array(vars.length).fill(0); for (let i=0;i<vars.length;i++) row[i] = nums[i];
        constraints.push({coeffs: row, sense:'<=', rhs, raw:'riesgo'});
      }
    }

    // Límites individuales: "máximo de N acciones/unidades de X" / "al menos N ... de X"
    const capMaxRe = /(?:máximo\s+de|no\s+más\s+de|a\s+lo\s+sumo)\s+([0-9\.\,]+)\s+(?:acciones|unidades)\s+de\s+([A-Z][A-Za-z\.]*\.?\s*[A-Z][A-Za-z\.]*)/gi;
    let c;
    const nameToIndex = {};
    vars.forEach((v,i)=>{ nameToIndex[v.symbol.toLowerCase()] = i; nameToIndex[v.name.toLowerCase()] = i; });
    while((c = capMaxRe.exec(raw)) !== null){
      const rhs = asNumber(c[1]); const comp = c[2].toLowerCase().trim();
      // map by first letter of company if matches variable name (U for U.S. Oil; H for Huber Steel)
      let idx = -1;
      const first = comp.charAt(0).toUpperCase();
      idx = vars.findIndex(v => v.name.toUpperCase() === first || v.symbol.toUpperCase() === first);
      if (idx<0) idx = 0;
      const row = new Array(vars.length).fill(0); row[idx]=1;
      constraints.push({coeffs: row, sense:'<=', rhs, raw:c[0]});
    }
    const capMinRe = /(?:mínimo\s+de|al\s+menos|no\s+menos\s+de)\s+([0-9\.\,]+)\s+(?:acciones|unidades)\s+de\s+([A-Z][A-Za-z\.]*\.?\s*[A-Z][A-Za-z\.]*)/gi;
    while((c = capMinRe.exec(raw)) !== null){
      const rhs = asNumber(c[1]); const comp = c[2].toLowerCase().trim();
      let idx = -1;
      const first = comp.charAt(0).toUpperCase();
      idx = vars.findIndex(v => v.name.toUpperCase() === first || v.symbol.toUpperCase() === first);
      if (idx<0) idx = 0;
      const row = new Array(vars.length).fill(0); row[idx]=1;
      constraints.push({coeffs: row, sense:'>=', rhs, raw:c[0]});
    }

    // No-negatividad automática
    for (let i=0;i<vars.length;i++){
      const row = new Array(vars.length).fill(0); row[i] = 1;
      constraints.push({coeffs: row, sense: '>=', rhs: 0, raw: `${vars[i].name} >= 0`});
    }

    constraints.forEach(cn=>{ if (typeof cn.rhs!=='number' || isNaN(cn.rhs)) cn.rhs=0; });
    return { raw:text, type, variables:vars, objective:{coeffs, direction:type}, constraints };
  }

  return { parseProblem };
})();

// ===== Simplex + Sensitivity =====
const Simplex = (()=>{
  const EPS = 1e-9;
  const toFixedSafe = (x,d=8)=> (isFinite(x)? Number(Number(x).toPrecision(d)) : x);

  function gaussJordanInverse(M){
    const n = M.length;
    const A = M.map(r => r.slice());
    const I = Array.from({length:n}, (_,i)=> Array.from({length:n}, (_,j)=> i===j?1:0));
    for (let i=0;i<n;i++){
      let piv = i;
      for (let r=i;r<n;r++){ if (Math.abs(A[r][i]) > Math.abs(A[piv][i])) piv = r; }
      if (Math.abs(A[piv][i]) < 1e-12) return null;
      if (piv !== i){ [A[i], A[piv]] = [A[piv], A[i]]; [I[i], I[piv]] = [I[piv], I[i]]; }
      const pv = A[i][i];
      for (let j=0;j<n;j++){ A[i][j] /= pv; I[i][j] /= pv; }
      for (let r=0;r<n;r++){
        if (r===i) continue;
        const f = A[r][i]; if (Math.abs(f)<1e-16) continue;
        for (let j=0;j<n;j++){ A[r][j] -= f*A[i][j]; I[r][j] -= f*I[i][j]; }
      }
    }
    return I;
  }

  function computeSensitivity(ctx){
    const { c_used, A_reduced, b_vec, newVarNames, basisIdx, finalTabTop } = ctx;
    const m = A_reduced.length, totalVars = newVarNames.length;
    const Bcols = basisIdx.map(idx => idx);
    const B = Array.from({length:m}, ()=> Array(m).fill(0));
    for (let col=0; col<m; col++){ const j = Bcols[col]; for (let i=0;i<m;i++) B[i][col] = A_reduced[i][j]; }
    const B_inv = gaussJordanInverse(B);
    if (!B_inv) return { warning:'Base singular para sensibilidad.' };

    const c_B = Bcols.map(j => c_used[j] || 0);
    const y = Array(m).fill(0);
    for (let i=0;i<m;i++){ let sum=0; for (let k=0;k<m;k++) sum += c_B[k]*B_inv[k][i]; y[i] = toFixedSafe(sum,8); }

    const reducedCosts = Array(totalVars).fill(0);
    for (let j=0;j<totalVars;j++){ let zj=0; for (let i=0;i<m;i++) zj += y[i]*A_reduced[i][j]; reducedCosts[j] = toFixedSafe((c_used[j]||0) - zj,8); }

    const isBasic = Array(totalVars).fill(false); basisIdx.forEach(j => isBasic[j]=true);

    const xB = Array(m).fill(0);
    for (let i=0;i<m;i++){ let s=0; for (let k=0;k<m;k++) s += B_inv[i][k]*b_vec[k]; xB[i] = toFixedSafe(s,8); }
    const rhsRanges = [];
    for (let i=0;i<m;i++){
      const col = B_inv.map(row => row[i]);
      let dmin = -Infinity, dmax = Infinity;
      for (let k=0;k<m;k++){
        const coeff = col[k]; if (Math.abs(coeff)<1e-12) continue;
        const bound = - xB[k] / coeff;
        if (coeff > 0){ if (bound > dmin) dmin = bound; }
        else { if (bound < dmax) dmax = bound; }
      }
      const baseRHS = b_vec[i];
      rhsRanges.push({ constraint:i+1, shadowPrice:y[i], rhs:baseRHS, deltaDown:toFixedSafe(dmin,8), deltaUp:toFixedSafe(dmax,8),
                       rhsMin: toFixedSafe(baseRHS + (isFinite(dmin)?dmin:0),8), rhsMax: toFixedSafe(baseRHS + (isFinite(dmax)?dmax:0),8)});
    }

    const T = finalTabTop;
    const objRanges = [];
    for (let j=0;j<totalVars;j++){
      if (!isBasic[j]){
        const rc = reducedCosts[j];
        objRanges.push({ varIndex:j, varName:newVarNames[j], basic:false, reducedCost:rc, allowDecrease:(isFinite(rc)?toFixedSafe(rc,8):null), allowIncrease:null });
      } else {
        const r = basisIdx.indexOf(j);
        let deltaLower = -Infinity, deltaUpper = Infinity;
        for (let q=0;q<totalVars;q++){
          if (isBasic[q]) continue;
          const rcq = reducedCosts[q], trq = T[r][q];
          if (Math.abs(trq)<1e-12) continue;
          const bound = rcq / trq;
          if (trq > 0){ if (bound < deltaUpper) deltaUpper = bound; }
          else { if (bound > deltaLower) deltaLower = bound; }
        }
        const allowInc = isFinite(deltaUpper) ? toFixedSafe(deltaUpper,8) : null;
        const allowDec = isFinite(-deltaLower) ? toFixedSafe(-deltaLower,8) : null;
        objRanges.push({ varIndex:j, varName:newVarNames[j], basic:true, reducedCost:0, allowDecrease:allowDec, allowIncrease:allowInc });
      }
    }

    return { y, reducedCosts, rhsRanges, objRanges, isBasic, newVarNames, c_used };
  }

  function solveSimplex(model){
    const isMin = (model.objective.direction === 'min');
    let c_orig = model.objective.coeffs.map(v => Number(v));
    if (isMin) c_orig = c_orig.map(v => -v);
    const m = model.constraints.length, n = model.variables.length;

    let A = [], b = [];
    const varNames = []; for(let j=0;j<n;j++) varNames.push(model.variables[j].name || `x${j+1}`);
    for(let i=0;i<m;i++){ A.push(model.constraints[i].coeffs.slice()); b.push(Number(model.constraints[i].rhs)); }

    let slackCount = 0, artificialCount = 0;
    const senses = model.constraints.map(c => c.sense);
    for(let i=0;i<m;i++){
      const sense = senses[i];
      if (sense === '<='){ for(let r=0;r<m;r++) A[r].push(r===i?1:0); varNames.push(`s${++slackCount}`); }
      else if (sense === '>='){ A[i] = A[i].map(v => -v); b[i] = -b[i]; for(let r=0;r<m;r++) A[r].push(r===i?1:0); varNames.push(`s${++slackCount}`); }
      else if (sense === '='){ for(let r=0;r<m;r++) A[r].push(r===i?1:0); varNames.push(`a${++artificialCount}`); }
      else { for(let r=0;r<m;r++) A[r].push(r===i?1:0); varNames.push(`s${++slackCount}`); }
    }

    const totalVars = varNames.length;
    let tableau = []; for(let i=0;i<m;i++){ const row = A[i].slice(); row.push(b[i]); tableau.push(row); }

    const basis = new Array(m).fill(-1);
    for(let i=0;i<m;i++){
      let found=false;
      for(let col=n; col<totalVars; col++){
        let id=true;
        for(let r=0;r<m;r++){
          const v = A[r][col];
          if (r===i){ if (Math.abs(v-1)>1e-9){ id=false; break; } } else { if (Math.abs(v)>1e-9){ id=false; break; } }
        }
        if(id){ basis[i]=col; found=true; break; }
      }
      if(!found){
        for(let col=0; col<n; col++){
          let id=true;
          for(let r=0;r<m;r++){
            const v=A[r][col];
            if (r===i){ if (Math.abs(v-1)>1e-9){ id=false; break; } } else { if (Math.abs(v)>1e-9){ id=false; break; } }
          }
          if(id){ basis[i]=col; break; }
        }
      }
    }

    function recordStep(){}

    function buildPhase1Objective(){
      const obj = new Array(totalVars+1).fill(0);
      for(let col=0; col<totalVars; col++){ if (String(varNames[col]).startsWith('a')) obj[col] = -1; }
      return obj;
    }

    tableau.push(buildPhase1Objective());
    for(let i=0;i<m;i++){
      const bc = basis[i];
      if (bc!==-1 && String(varNames[bc]).startsWith('a')){ for(let col=0; col<=totalVars; col++) tableau[m][col] += tableau[i][col]; }
    }

    function iterateSimplex(tab, basisArr, maxIter=200){
      const nRows = tab.length - 1, nCols = tab[0].length;
      for(let iter=0; iter<maxIter; iter++){
        const obj = tab[nRows];
        let entering=-1, most=0;
        for(let j=0;j<nCols-1;j++){ if (obj[j] < most - 1e-10){ most=obj[j]; entering=j; } }
        if (entering===-1){ return {status:'optimal'}; }
        let leaving=-1, minRatio=Infinity;
        for(let i=0;i<nRows;i++){
          const a = tab[i][entering], rhs = tab[i][nCols-1];
          if (a>1e-12){
            const ratio = rhs/a; if (ratio < minRatio - 1e-12){ minRatio=ratio; leaving=i; }
          }
        }
        if (leaving===-1){ return {status:'unbounded', entering}; }
        const pivot = tab[leaving][entering];
        for(let j=0;j<nCols;j++) tab[leaving][j] = tab[leaving][j]/pivot;
        for(let i=0;i<tab.length;i++){
          if(i===leaving) continue;
          const f = tab[i][entering]; if (Math.abs(f)<1e-12) continue;
          for(let j=0;j<nCols;j++) tab[i][j] = tab[i][j] - f*tab[leaving][j];
        }
        basisArr[leaving]=entering;
      }
      return {status:'maxiter'};
    }

    const p1 = iterateSimplex(tableau, basis, 200);
    const phase1Value = tableau[tableau.length-1][tableau[0].length-1];
    if (Math.abs(phase1Value) > 1e-6){ return { status:'infeasible', message:'El problema es inviable (Fase I > 0).' }; }

    const totalVarsOld = varNames.length;
    const artCols = []; for(let col=0; col<totalVarsOld; col++){ if (String(varNames[col]).startsWith('a')) artCols.push(col); }
    for(const acol of artCols){
      const rowIdx = basis.indexOf(acol); if (rowIdx===-1) continue;
      let foundCol=-1;
      for(let j=0;j<tableau[0].length-1;j++){ if (String(varNames[j]).startsWith('a')) continue; if (Math.abs(tableau[rowIdx][j])>1e-10){ foundCol=j; break; } }
      if (foundCol!==-1){
        const nCols=tableau[0].length, pivot = tableau[rowIdx][foundCol];
        for(let j=0;j<nCols;j++) tableau[rowIdx][j] = tableau[rowIdx][j]/pivot;
        for(let i=0;i<tableau.length;i++){
          if (i===rowIdx) continue;
          const f = tableau[i][foundCol]; if (Math.abs(f)<1e-12) continue;
          for(let j=0;j<nCols;j++) tableau[i][j] = tableau[i][j] - f*tableau[rowIdx][j];
        }
        basis[rowIdx]=foundCol;
      }
    }

    const keepCols = []; for(let col=0; col<totalVarsOld; col++){ if (!String(varNames[col]).startsWith('a')) keepCols.push(col); }
    const newVarNames = keepCols.map(i=>varNames[i]);
    const newTab = []; for(let i=0;i<tableau.length;i++){ const row=[]; for(const col of keepCols) row.push(tableau[i][col]); row.push(tableau[i][tableau[i].length-1]); newTab.push(row); }
    const newBasis = basis.map(bc => (bc===-1? -1 : keepCols.indexOf(bc)));

    const A_full = A.map(r => r.slice());
    const A_reduced = Array.from({length:m}, ()=> Array(newVarNames.length).fill(0));
    for (let i=0;i<m;i++){ for (let jj=0; jj<newVarNames.length; jj++){ const origCol = keepCols[jj]; A_reduced[i][jj] = A_full[i][origCol]; } }

    const newTotalVars = newVarNames.length;
    const objRow = new Array(newTotalVars+1).fill(0);
    for(let j=0;j<n;j++){ const newCol = keepCols.indexOf(j); if (newCol!==-1) objRow[newCol] = -c_orig[j]; }
    newTab[newTab.length-1] = objRow;
    for(let i=0;i<m;i++){
      const bc = newBasis[i];
      if (bc!==-1){
        const coef = newTab[newTab.length-1][bc];
        if (Math.abs(coef)>1e-12){ for(let j=0;j<newTab[0].length;j++) newTab[newTab.length-1][j] -= coef*newTab[i][j]; }
      }
    }

    const p2 = iterateSimplex(newTab, newBasis, 200);
    if (p2.status==='unbounded'){ return { status:'unbounded', message:'Problema no acotado en Fase II.' }; }

    const finalTab = newTab;
    const nColsFinal = finalTab[0].length;
    const solutionAll = new Array(newTotalVars).fill(0);
    for(let i=0;i<m;i++){ const bc = newBasis[i]; if (bc!==-1 && bc<newTotalVars) solutionAll[bc] = toFixedSafe(finalTab[i][nColsFinal-1],8); }
    const originalValues = []; for(let j=0;j<n;j++){ const newCol = keepCols.indexOf(j); originalValues.push( newCol!==-1 ? toFixedSafe(solutionAll[newCol],8) : 0 ); }
    const slackValues = []; for(let j=0;j<newTotalVars - n;j++) slackValues.push( toFixedSafe(solutionAll[n + j],8) );
    const objValue = toFixedSafe(finalTab[finalTab.length-1][nColsFinal-1],8);
    const finalObjective = isMin ? -objValue : objValue;

    const c_used = []; for (let jj=0; jj<newVarNames.length; jj++){ if (jj < n) c_used.push(c_orig[jj] || 0); else c_used.push(0); }
    const finalTabTop = []; for (let i=0;i<m;i++){ finalTabTop.push(finalTab[i].slice(0, finalTab[0].length-1)); }

    const sens = computeSensitivity({ c_used, A_reduced, b_vec:b, newVarNames, basisIdx:newBasis, finalTabTop });

    return { status:'optimal', solution:{ original:originalValues, slack:slackValues, objective:finalObjective, basis:newBasis }, varNames:newVarNames, sensitivity:sens, c_used };
  }

  return { solveSimplex };
})();

// ===== Graph (Canvas) =====
const Graph2D = (()=>{
  function plot(canvas, model, solution){
    const ctx = canvas.getContext('2d');
    ctx.clearRect(0,0,canvas.width, canvas.height);
    if (!model || !solution) return;
    if (!model.variables || model.variables.length !== 2) return;

    const cons = model.constraints||[];
    const xMax = estimateMax(model, solution);
    const yMax = xMax;
    // margins
    const m = {l:60, r:20, t:20, b:45};
    const W = canvas.width, H = canvas.height;
    const chart = { x0:m.l, y0:H-m.b, x1:W-m.r, y1:m.t };
    const w = chart.x1-chart.x0, h = chart.y0-chart.y1;
    // axes
    ctx.strokeStyle = '#111';
    ctx.lineWidth = 1;
    // x axis
    ctx.beginPath(); ctx.moveTo(chart.x0, chart.y0); ctx.lineTo(chart.x1, chart.y0); ctx.stroke();
    // y axis
    ctx.beginPath(); ctx.moveTo(chart.x0, chart.y0); ctx.lineTo(chart.x0, chart.y1); ctx.stroke();
    // ticks
    ctx.fillStyle = '#111'; ctx.font = '12px system-ui';
    const ticks = 6;
    for (let i=0;i<=ticks;i++){
      const xv = (xMax/ticks)*i;
      const x = chart.x0 + (xv/xMax)*w;
      ctx.beginPath(); ctx.moveTo(x, chart.y0); ctx.lineTo(x, chart.y0+5); ctx.stroke();
      ctx.fillText(String(Math.round(xv)), x-6, chart.y0+16);
      const yv = (yMax/ticks)*i;
      const y = chart.y0 - (yv/yMax)*h;
      ctx.beginPath(); ctx.moveTo(chart.x0-5, y); ctx.lineTo(chart.x0, y); ctx.stroke();
      ctx.fillText(String(Math.round(yv)), chart.x0-28, y+4);
    }
    // labels
    ctx.fillText(model.variables[0].name, chart.x1-20, chart.y0+30);
    ctx.fillText(model.variables[1].name, chart.x0-35, chart.y1+10);

    // constraint lines
    cons.forEach((c,idx)=>{
      const a1 = c.coeffs[0]||0, a2 = c.coeffs[1]||0, rhs=c.rhs;
      if (Math.abs(a2) < 1e-9 && Math.abs(a1) < 1e-9) return;
      let p1, p2;
      if (Math.abs(a2) < 1e-9){
        // vertical: a1 x = rhs
        const x = rhs / a1; if (!isFinite(x)) return;
        p1 = worldToScreen(x, 0, chart, xMax, yMax);
        p2 = worldToScreen(x, yMax, chart, xMax, yMax);
      } else {
        // y = (rhs - a1 x)/a2
        const yAt0 = rhs / a2;
        const yAtXmax = (rhs - a1 * xMax)/a2;
        p1 = worldToScreen(0, yAt0, chart, xMax, yMax);
        p2 = worldToScreen(xMax, yAtXmax, chart, xMax, yMax);
      }
      ctx.strokeStyle = '#2563eb';
      ctx.lineWidth = 1;
      ctx.beginPath(); ctx.moveTo(p1.x, p1.y); ctx.lineTo(p2.x, p2.y); ctx.stroke();
      ctx.fillStyle = '#2563eb';
      ctx.fillText(`R${idx+1}`, p2.x+4, p2.y);
    });

    // optimal point
    const ox = solution.original[0]||0;
    const oy = solution.original[1]||0;
    const p = worldToScreen(ox, oy, chart, xMax, yMax);
    ctx.fillStyle = '#d97706';
    ctx.beginPath(); ctx.arc(p.x, p.y, 4, 0, Math.PI*2); ctx.fill();
    ctx.fillText('Óptimo', p.x+6, p.y-6);
  }

  function worldToScreen(x, y, chart, xMax, yMax){
    const w = chart.x1-chart.x0, h = chart.y0-chart.y1;
    const xx = chart.x0 + (x/xMax)*w;
    const yy = chart.y0 - (y/yMax)*h;
    return {x:xx, y:yy};
  }
  function estimateMax(model, solution){
    let max = 10;
    model.constraints.forEach(c => { if (c.rhs && c.rhs>max) max = c.rhs; });
    if (solution.original){
      max = Math.max(max, (solution.original[0]||0)*1.5, (solution.original[1]||0)*1.5);
    }
    return Math.max(10, Math.ceil(max/10)*10);
  }

  return { plot };
})();

// ===== App =====
(()=>{
  const { parseProblem } = Parser;
  const { solveSimplex } = Simplex;
  const { plot } = Graph2D;

  let model = {
    type: 'max',
    variables: [{name:'x1', label:'x1'}, {name:'x2', label:'x2'}],
    objective: { coeffs: [1,1], direction: 'max' },
    constraints: [{ coeffs:[1,0], sense:'<=', rhs: 10 }, { coeffs:[0,1], sense:'<=', rhs: 10 }, { coeffs:[1,0], sense: '>=', rhs: 0 }, { coeffs:[0,1], sense: '>=', rhs: 0 }]
  };

  const input = document.getElementById('inputText');
  const btnAutoParse = document.getElementById('btnAutoParse');
  const btnLoadExample = document.getElementById('btnLoadExample');
  const btnClear = document.getElementById('btnClear');
  const btnAddVar = document.getElementById('btnAddVar');
  const btnRemoveVar = document.getElementById('btnRemoveVar');
  const varsTable = document.getElementById('varsTable');
  const objRow = document.getElementById('objRow');
  const constraintsDiv = document.getElementById('constraints');
  const btnAddConstraint = document.getElementById('btnAddConstraint');
  const btnClearConstraints = document.getElementById('btnClearConstraints');
  const btnSolve = document.getElementById('btnSolve');
  const statusBox = document.getElementById('statusBox');
  const finalAnalysis = document.getElementById('finalAnalysis');
  const canvas = document.getElementById('plot2d');
  const plotNote = document.getElementById('plotNote');

  function ensureSizes(){
    const V = model.variables.length;
    if (!model.objective.coeffs) model.objective.coeffs = [];
    while (model.objective.coeffs.length < V) model.objective.coeffs.push(0);
    if (model.objective.coeffs.length > V) model.objective.coeffs = model.objective.coeffs.slice(0,V);
    model.constraints.forEach(c => { while (c.coeffs.length < V) c.coeffs.push(0); if (c.coeffs.length > V) c.coeffs = c.coeffs.slice(0,V); });
  }

  function render(){
    document.querySelectorAll("input[name='objType']").forEach(r => {
      r.checked = (r.value === model.type);
      r.onchange = () => { model.type = r.value; model.objective.direction = r.value; };
    });
    renderVars(); renderObjective(); renderConstraints();
  }

  function renderVars(){
    const tbl = document.createElement('table');
    const thead = document.createElement('thead');
    thead.innerHTML = `<tr><th>#</th><th>Nombre</th><th>Etiqueta/Símbolo</th></tr>`;
    tbl.appendChild(thead);
    const tbody = document.createElement('tbody');
    model.variables.forEach((v,i)=>{
      const tr = document.createElement('tr');
      tr.innerHTML = `<td>${i+1}</td>
        <td><input type="text" value="${v.name}" data-i="${i}" data-field="name"/></td>
        <td><input type="text" value="${v.label||v.name}" data-i="${i}" data-field="label"/></td>`;
      tbody.appendChild(tr);
    });
    tbl.appendChild(tbody);
    varsTable.innerHTML = ''; varsTable.appendChild(tbl);
    varsTable.querySelectorAll('input').forEach(inp => {
      inp.oninput = (e)=>{
        const i = Number(e.target.getAttribute('data-i'));
        const field = e.target.getAttribute('data-field');
        model.variables[i][field] = e.target.value || model.variables[i][field];
        ensureSizes(); renderObjective(); renderConstraints();
      };
    });
  }

  function renderObjective(){
    ensureSizes();
    const V = model.variables.length;
    const row = document.createElement('div');
    const parts = [];
    for (let i=0;i<V;i++){
      parts.push(`<span class="badge">${model.variables[i].name}</span><input type="number" step="any" data-i="${i}" value="${model.objective.coeffs[i]}"/>`);
    }
    row.innerHTML = parts.join(' + ');
    objRow.innerHTML = ''; objRow.appendChild(row);
    objRow.querySelectorAll('input').forEach(inp => { inp.oninput = (e)=>{ const i = Number(e.target.getAttribute('data-i')); model.objective.coeffs[i] = Number(e.target.value||0); }; });
  }

  function renderConstraints(){
    ensureSizes();
    const V = model.variables.length;
    const wrap = document.createElement('div');
    model.constraints.forEach((c,idx)=>{
      const line = document.createElement('div');
      const left = [];
      for (let i=0;i<V;i++){
        left.push(`<span class="badge">${model.variables[i].name}</span><input type="number" step="any" data-ci="${idx}" data-vi="${i}" value="${c.coeffs[i]}"/>`);
      }
      const senseSelect = `<select data-ci="${idx}" data-field="sense">
        <option value="<=" ${c.sense==="<="?"selected":""}>&le;</option>
        <option value="=" ${c.sense==="="?"selected":""}>=</option>
        <option value=">=" ${c.sense===">="?"selected":""}>&ge;</option>
      </select>`;
      line.innerHTML = `${left.join(' + ')} ${senseSelect} <input type="number" step="any" data-ci="${idx}" data-field="rhs" value="${c.rhs}"/>
      <button class="secondary" data-del="${idx}">Eliminar</button>`;
      line.style.marginBottom = '8px'; wrap.appendChild(line);
    });
    constraintsDiv.innerHTML = ''; constraintsDiv.appendChild(wrap);

    constraintsDiv.querySelectorAll('input[type="number"]').forEach(inp => {
      inp.oninput = (e)=>{
        const ci = Number(e.target.getAttribute('data-ci'));
        const vi = e.target.getAttribute('data-vi');
        const field = e.target.getAttribute('data-field');
        if (vi !== null && vi !== undefined){ model.constraints[ci].coeffs[Number(vi)] = Number(e.target.value||0); }
        else if (field === 'rhs'){ model.constraints[ci].rhs = Number(e.target.value||0); }
      };
    });
    constraintsDiv.querySelectorAll('select').forEach(sel => { sel.onchange = (e)=>{ const ci = Number(e.target.getAttribute('data-ci')); const field = e.target.getAttribute('data-field'); model.constraints[ci][field] = e.target.value; }; });
    constraintsDiv.querySelectorAll('button[data-del]').forEach(btn => { btn.onclick = (e)=>{ const idx = Number(e.target.getAttribute('data-del')); model.constraints.splice(idx,1); renderConstraints(); }; });
  }

  btnAddVar.onclick = ()=>{ const k = model.variables.length+1; model.variables.push({name:`x${k}`, label:`x${k}`}); model.objective.coeffs.push(0); model.constraints.forEach(c=> c.coeffs.push(0)); render(); };
  btnRemoveVar.onclick = ()=>{ if (model.variables.length<=1) return; model.variables.pop(); model.objective.coeffs.pop(); model.constraints.forEach(c=> c.coeffs.pop()); render(); };
  btnAddConstraint.onclick = ()=>{ model.constraints.push({ coeffs: new Array(model.variables.length).fill(0), sense:'<=', rhs:0 }); renderConstraints(); };
  btnClearConstraints.onclick = ()=>{ model.constraints = []; renderConstraints(); };
  btnClear.onclick = ()=>{ input.value=''; input.focus(); };

  btnLoadExample.onclick = ()=>{
    input.value = `Investment Advisors, Inc. es una firma de corretaje que administra portafolios
de acciones para varios clientes. Un portafolio en particular consta de U
acciones de U.S. Oil y H acciones de Huber Steel. El rendimiento anual para
U.S. Oil es $3 por acción, y para Huber Steel es $5 por acción. Las acciones de
U.S. Oil se venden a $25 por acción y las de Huber Steel a $50. El portafolio
tiene $80,000 para invertir. El índice de riesgo del portafolio (0.50 por acción de
U.S. Oil y 0.25 por acción de Huber Steel) tiene un máximo de 700. Además, el
portafolio está limitado a un máximo de 1000 acciones de U.S. Oil. Maximizar rendimiento.`;
    input.focus();
  };

  btnAutoParse.onclick = ()=>{
    const txt = input.value.trim();
    if (!txt){ alert('Pega un enunciado primero.'); input.focus(); return; }
    const parsed = parseProblem(txt);
    model.type = parsed.type;
    model.objective.direction = parsed.objective.direction;
    model.variables = parsed.variables.map((v,i)=>({name: v.name || `x${i+1}`, label: v.symbol || v.label || v.name || `x${i+1}`}));
    model.objective.coeffs = parsed.objective.coeffs.slice();
    model.constraints = parsed.constraints.map(c => ({ coeffs:c.coeffs.slice(), sense:c.sense, rhs: c.rhs }));
    if (model.constraints.length===0){ model.constraints = [{ coeffs:new Array(model.variables.length).fill(0), sense:'<=', rhs:0 }]; }
    render();
  };

  btnSolve.onclick = ()=>{
    ensureSizes();
    const result = solveSimplex({
      type: model.type,
      variables: model.variables,
      objective: { coeffs: model.objective.coeffs.slice(), direction: model.type },
      constraints: model.constraints.map(c => ({ coeffs:c.coeffs.slice(), sense:c.sense, rhs: c.rhs }))
    });

    finalAnalysis.innerHTML = '';
    const statusMap = {
      'optimal': '<div class="status-ok"><b>Óptimo encontrado</b></div>',
      'infeasible': '<div class="status-err"><b>Inviable</b>: no hay solución factible.</div>',
      'unbounded': '<div class="status-warn"><b>No acotado</b>: el objetivo crece sin límite.</div>',
      'unknown': '<div class="status-warn"><b>Estado desconocido</b>.</div>'
    };
    statusBox.innerHTML = statusMap[result.status] || '';

    if (result.status === 'optimal'){
      const sol = result.solution;
      let html = '';
      html += `<b>Valor objetivo:</b> ${sol.objective}<br/>`;
      html += `<b>Variables:</b><br/>`;
      model.variables.forEach((v,i)=> html += `&nbsp;&nbsp;${v.name} (${v.label}): ${sol.original[i]}<br/>`);
      html += `<b>Slacks por restricción:</b><br/>`;
      model.constraints.forEach((c,i)=>{ const s = sol.slack[i]; html += `&nbsp;&nbsp;R${i+1}: ${s} ${Math.abs(s)<1e-6 ? '(vinculante)' : '(no vinculante)'}<br/>`; });

      const sens = result.sensitivity;
      if (sens && !sens.warning){
        html += `<h3>Informe de sensibilidad (Excel-like)</h3>`;
        html += '<h4>Restricciones</h4>';
        html += '<table><thead><tr><th>Restricción</th><th>Precio sombra</th><th>RHS</th><th>Allowable Increase (RHS)</th><th>Allowable Decrease (RHS)</th></tr></thead><tbody>';
        sens.rhsRanges.forEach(r => {
          const inc = (isFinite(r.deltaUp) ? r.deltaUp : '∞');
          const dec = (isFinite(-r.deltaDown) ? -r.deltaDown : '∞');
          html += `<tr><td>R${r.constraint}</td><td>${r.shadowPrice}</td><td>${r.rhs}</td><td>${inc}</td><td>${dec}</td></tr>`;
        });
        html += '</tbody></table>';

        html += '<h4>Variables</h4>';
        html += '<table><thead><tr><th>Variable</th><th>Final Value</th><th>Reduced Cost</th><th>Objective Coefficient</th><th>Allowable Increase</th><th>Allowable Decrease</th></tr></thead><tbody>';
        sens.objRanges.forEach(v => {
          const finalVal = result.solution.original[v.varIndex];
          const coeff = result.c_used ? result.c_used[v.varIndex] : (v.basic?0:0);
          const inc = (v.allowIncrease===null?'∞':v.allowIncrease);
          const dec = (v.allowDecrease===null?'∞':v.allowDecrease);
          html += `<tr><td>${v.varName}</td><td>${finalVal}</td><td>${v.reducedCost}</td><td>${coeff}</td><td>${inc}</td><td>${dec}</td></tr>`;
        });
        html += '</tbody></table>';
      } else if (sens && sens.warning){
        html += `<div class="status-warn">${sens.warning}</div>`;
      }

      finalAnalysis.innerHTML = html;

      // Plot if exactly 2 variables
      const twoVars = model.variables.length === 2;
      if (twoVars){
        plot(canvas, { variables:model.variables, constraints:model.constraints }, sol);
        plotNote.innerText = 'Líneas: restricciones. Punto: solución óptima.';
      } else {
        const ctx = canvas.getContext('2d');
        ctx.clearRect(0,0,canvas.width, canvas.height);
        plotNote.innerText = 'La gráfica solo se muestra con exactamente 2 variables.';
      }
    } else if (result.message){
      finalAnalysis.innerHTML = `<div class="status-err">${result.message}</div>`;
      const ctx = canvas.getContext('2d');
      ctx.clearRect(0,0,canvas.width, canvas.height);
      plotNote.innerText = '';
    }
  };

  render();
})();
