/* app.js
   Lógica do gerenciador: armazenamento local (localStorage), criação de dias, registro de apostas,
   cálculo de saldo final diário, martingale opcional, gráfico de saldo com Chart.js, export/import CSV.
   Comentários em PT-BR explicando cada parte.
*/

/* ---------- Utilitários ---------- */

// Formata número para moeda BRL
const fmt = (v) => {
  return Number(v).toLocaleString("pt-BR", {
    style: "currency",
    currency: "BRL",
  });
};

// Arredonda para 2 casas (segurança em cálculos de apostas)
const round2 = (n) => Math.round((n + Number.EPSILON) * 100) / 100;

/* ---------- Estado e persistência ---------- */

// Estado principal mantido em localStorage com a chave abaixo:
const STORAGE_KEY = "blaze_manager_v1";

// Estrutura padrão de dados:
const defaultState = {
  config: {
    initialBankroll: 1000.0,
    defaultPercent: 1.0, // porcentagem por entrada
    maxMartingale: 2,
    colorsPerDay: 3,
  },
  bankrollHistory: [], // [{date:'YYYY-MM-DD', finalBalance:123.45}]
  days: [], // lista de dias com suas apostas
};

// Carrega estado do localStorage ou inicializa padrão
function loadState() {
  const raw = localStorage.getItem(STORAGE_KEY);
  if (!raw) {
    saveState(defaultState);
    return JSON.parse(JSON.stringify(defaultState));
  }
  try {
    const s = JSON.parse(raw);
    // compatibilidade: se campos faltarem, preencha
    const merged = { ...defaultState, ...s };
    merged.config = { ...defaultState.config, ...(s.config || {}) };
    merged.days = s.days || [];
    merged.bankrollHistory = s.bankrollHistory || [];
    return merged;
  } catch (e) {
    console.error("Erro ao ler storage, resetando:", e);
    localStorage.removeItem(STORAGE_KEY);
    saveState(defaultState);
    return JSON.parse(JSON.stringify(defaultState));
  }
}

function saveState(state) {
  localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
}

/* ---------- Inicialização do app e elementos DOM ---------- */

let state = loadState();

// Elementos principais
const initialBankrollEl = document.getElementById("initialBankroll");
const defaultPercentEl = document.getElementById("defaultPercent");
const maxMartingaleEl = document.getElementById("maxMartingale");
const colorsPerDayEl = document.getElementById("colorsPerDay");

const btnSaveConfig = document.getElementById("btnSaveConfig");
const btnResetAll = document.getElementById("btnResetAll");

const dayDateEl = document.getElementById("dayDate");
const dayEntriesCountEl = document.getElementById("dayEntriesCount");
const dayUseMartingaleEl = document.getElementById("dayUseMartingale");
const btnCreateDay = document.getElementById("btnCreateDay");
const btnAutoSuggest = document.getElementById("btnAutoSuggest");

const dayListContainer = document.getElementById("dayListContainer");

const statInitial = document.getElementById("statInitial");
const statCurrent = document.getElementById("statCurrent");
const statDays = document.getElementById("statDays");
const statROI = document.getElementById("statROI");

const balanceChartEl = document.getElementById("balanceChart");

const btnExportCSV = document.getElementById("btnExportCSV");
const importFileEl = document.getElementById("importFile");

const btnResetAllEl = document.getElementById("btnResetAll");

/* ---------- Eventos UI ---------- */

btnSaveConfig.addEventListener("click", () => {
  // Salva configurações básicas
  state.config.initialBankroll = round2(Number(initialBankrollEl.value) || 0);
  state.config.defaultPercent = Number(defaultPercentEl.value) || 1; // agora é % POR DIA
  state.config.maxMartingale = parseInt(maxMartingaleEl.value) || 0;
  state.config.colorsPerDay = parseInt(colorsPerDayEl.value) || 1;
  saveState(state);

  // Recalcula automaticamente percentuais e valores de todas as entradas
  recalcAllEntryValues();

  // Regenera projeção/ gráfico se existe função generateProjection
  if (typeof generateProjection === "function") generateProjection();

  render();
  alert("Configurações salvas e entradas recalculadas automaticamente.");
});

btnResetAllEl.addEventListener("click", () => {
  if (
    !confirm(
      "Resetar todos os dados e configurações? Essa ação não pode ser desfeita."
    )
  )
    return;
  state = JSON.parse(JSON.stringify(defaultState));
  saveState(state);
  loadIntoForm();
  render();
});

btnCreateDay.addEventListener("click", () => {
  const date = dayDateEl.value || new Date().toISOString().slice(0, 10);
  const entries =
    parseInt(dayEntriesCountEl.value) || state.config.colorsPerDay;
  const useMartingale = dayUseMartingaleEl.value === "yes";

  // Cria estrutura do dia com entradas (percent e betValue serão preenchidos por recalcAllEntryValues)
  const day = {
    id: "d_" + Date.now(),
    date,
    entries: [],
    useMartingale,
    note: "",
  };
  for (let i = 0; i < entries; i++) {
    day.entries.push({
      id: "e_" + i,
      label: `Aposta ${i + 1}`,
      percent: 0, // preenchido por recalcAllEntryValues()
      betValue: 0, // preenchido por recalcAllEntryValues()
      result: null,
      martingaleStep: 0,
    });
  }

  state.days.unshift(day); // adiciona no início (mais recente)
  saveState(state);

  // Recalcula todas as entradas (assim o novo dia já fica com % e betValue sugeridos)
  recalcAllEntryValues();

  render();
});

btnAutoSuggest.addEventListener("click", () => {
  const currentBankroll = computeCurrentBankroll();
  if (state.days.length === 0) {
    alert("Nenhum dia disponível para sugerir entradas. Crie um dia primeiro.");
    return;
  }

  // Escolhe o dia que está aberto (edit) ou, se nenhum aberto, o mais recente (state.days[0])
  let targetDay = null;
  const openBody = document.querySelector('.day-body[style*="display:block"]');
  if (openBody) {
    const id = openBody.id.replace("body-", "");
    targetDay = state.days.find((d) => d.id === id);
  }
  if (!targetDay) targetDay = state.days[0]; // último criado

  const numEntries = targetDay.entries.length || state.config.colorsPerDay;
  const perEntryPercent = round2(state.config.defaultPercent / numEntries);

  // Preenche sequencialmente com base na banca atual (correndo se houver results)
  const PAYOUT = 1.98;
  let runningBank = currentBankroll;

  targetDay.entries.forEach((e, idx) => {
    e.percent = perEntryPercent;
    if (idx === targetDay.entries.length - 1) {
      // ajuste para somar exatamente defaultPercent
      const percentSum = round2(perEntryPercent * numEntries);
      const adjust = round2(state.config.defaultPercent - percentSum);
      e.percent = round2(e.percent + adjust);
    }

    e.betValue = round2((e.percent / 100) * runningBank);

    // se já existir resultado registrado, atualiza runningBank imediatamente (assim sugestões posteriores no mesmo dia mudam)
    if (e.result === "win") {
      const payout = round2(e.betValue * PAYOUT);
      runningBank = round2(runningBank - e.betValue + payout);
    } else if (e.result === "loss") {
      runningBank = round2(runningBank - e.betValue);
    }
  });

  saveState(state);

  // Recalcula tudo para propagar mudanças nos dias seguintes
  recalcAllEntryValues();
  render();
});

/* Exportar CSV: dias + entradas */
btnExportCSV.addEventListener("click", () => {
  const rows = [];
  rows.push([
    "date",
    "entry_label",
    "percent",
    "betValue",
    "result",
    "useMartingale",
    "note",
  ]);
  for (const d of state.days.slice().reverse()) {
    for (const e of d.entries) {
      rows.push([
        d.date,
        e.label,
        e.percent,
        e.betValue,
        e.result || "",
        d.useMartingale ? "yes" : "no",
        d.note || "",
      ]);
    }
  }
  const csv = rows
    .map((r) =>
      r.map((cell) => `"${String(cell).replace(/"/g, '""')}"`).join(",")
    )
    .join("\n");
  const blob = new Blob([csv], { type: "text/csv;charset=utf-8;" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = `blaze_manager_export_${new Date()
    .toISOString()
    .slice(0, 10)}.csv`;
  a.click();
  URL.revokeObjectURL(url);
});

/* Import CSV simples: substitui dias (básico, aceita o formato exportado acima) */
importFileEl.addEventListener("change", (ev) => {
  const f = ev.target.files[0];
  if (!f) return;
  const reader = new FileReader();
  reader.onload = () => {
    const txt = reader.result;
    // parse básico CSV (expecting exported format)
    const lines = txt
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter((l) => l.length > 0);
    if (lines.length < 2) {
      alert("CSV inválido.");
      return;
    }
    const data = lines.slice(1).map((l) => {
      // split respecting quotes (very simple)
      const parts = l
        .match(/("([^"]|"")*"|[^,]+)(?=,|$)/g)
        .map((s) => s.replace(/^"|"$/g, "").replace(/""/g, '"'));
      return parts;
    });
    // transform into days structure
    const daysMap = {};
    data.forEach((row) => {
      const [date, label, percent, betValue, result, useMartingale, note] = row;
      if (!daysMap[date])
        daysMap[date] = {
          id: "imp_" + date,
          date,
          entries: [],
          useMartingale: useMartingale === "yes",
          note: note || "",
        };
      daysMap[date].entries.push({
        id: "imp_" + Math.random().toString(36).slice(2, 9),
        label,
        percent: Number(percent) || state.config.defaultPercent,
        betValue: round2(Number(betValue) || 0),
        result: result || null,
        martingaleStep: 0,
      });
    });
    // replace days with imported days (order from newest to oldest)
    state.days = Object.values(daysMap).sort((a, b) =>
      b.date.localeCompare(a.date)
    );
    saveState(state);
    render();
    alert("Importação concluída.");
  };
  reader.readAsText(f, "utf-8");
});

/* ---------- Cálculos financeiros ---------- */

/*
  Regra de cálculo:
  - Um dia tem N entradas. Cada entrada tem um valor (percentual da banca "no início do dia" ou do "saldo atual" dependendo da sua preferência).
  - Para simplicidade e previsibilidade, aqui definimos: cada entrada usa % da banca disponível **no início do dia**.
  - Se usar martingale: quando der loss, o próximo bet daquela sequência (mesma "entrada") é calculado para recuperar perdas + lucro da primeira aposta da sequência.
  - Nota: Martingale aumenta substancialmente o risco; limite com maxMartingale na configuração.
*/

function computeDayResults(day, startingBankroll) {
  // Retorna objeto com finalBalance e histórico de bets
  let bankroll = startingBankroll;
  const bets = [];
  const percBase = state.config.defaultPercent / 100;

  // Para cada entrada do dia, processamos uma mini-sequência martingale se ativado
  day.entries.forEach((entry, index) => {
    // Valor base para essa entrada = % da banca no início do dia
    const baseBet = round2(
      startingBankroll *
        (entry.percent / 100 || state.config.defaultPercent / 100)
    );
    if (!day.useMartingale) {
      // Se não usa martingale, aplicamos valor único
      const value =
        entry.betValue && entry.betValue > 0 ? round2(entry.betValue) : baseBet;
      if (entry.result === "win") {
        // Em Blaze double, payout típico ~1.98x (depende). Aqui usamos payout 1.98 como exemplo conservador.
        const payout = round2(value * 1.98);
        bankroll = round2(bankroll - value + payout);
      } else if (entry.result === "loss") {
        bankroll = round2(bankroll - value);
      }
      bets.push({
        label: entry.label,
        bet: value,
        result: entry.result,
        balanceAfter: bankroll,
      });
    } else {
      // Martingale: repetimos até maxMartingale steps ou até ganhar
      let step = 0;
      let won = false;
      // Se o usuário já preencheu betValue e resultado em sequência (por exemplo, várias entradas com same label), tentaremos respeitar.
      // Para controlar sequência, usaremos entry.martingaleStep (0 = primeiro)
      while (step <= state.config.maxMartingale && !won) {
        const multiplier = step === 0 ? 1 : 2 ** step; // estratégia básica: dobrar
        const value = round2(baseBet * multiplier);
        // Para simplificar, o resultado do step é o mesmo que entry.result (espera-se que cada step seja preenchido manualmente se o jogador for registrar cada perda)
        // Aqui, se entry.result === 'win' => assume que ganhou no primeiro passo; if 'loss' assume perdeu (não temos info por step)
        // Implementação prática: se ao registrar você quer representar cada martingale como uma entrada separada, crie entradas separadas.
        const assumedResult = entry.result; // simplificação
        if (assumedResult === "win") {
          const payout = round2(value * 1.98);
          bankroll = round2(bankroll - value + payout);
          bets.push({
            label: entry.label + (step ? ` (m${step})` : ""),
            bet: value,
            result: "win",
            balanceAfter: bankroll,
          });
          won = true;
        } else {
          // loss
          bankroll = round2(bankroll - value);
          bets.push({
            label: entry.label + (step ? ` (m${step})` : ""),
            bet: value,
            result: "loss",
            balanceAfter: bankroll,
          });
          // passa para próximo step se houver
        }
        step++;
      }
    }
  });

  return { finalBalance: bankroll, bets };
}

/* Recalcula percentuais e betValue para TODOS os dias, em ordem cronológica.
   - Divide state.config.defaultPercent igualmente entre as apostas de cada dia.
   - Calcula betValue = percent% * bankrollNoInicioDoDia.
   - Atualiza o estado e salva.
*/
function recalcAllEntryValues() {
  // Payout exemplo (mude se quiser outro payout)
  const PAYOUT = 1.98;

  // dias do mais antigo para o mais novo
  const daysChrono = state.days
    .slice()
    .sort((a, b) => a.date.localeCompare(b.date));
  let bankroll = state.config.initialBankroll;

  for (const d of daysChrono) {
    // numero de apostas neste dia
    const numEntries =
      d.entries && d.entries.length
        ? d.entries.length
        : state.config.colorsPerDay || 1;

    // % por entrada (divisão igualitária do % do dia)
    const perEntryPercent = round2(state.config.defaultPercent / numEntries);
    const percentSum = round2(perEntryPercent * numEntries);
    const adjust = round2(state.config.defaultPercent - percentSum);

    // Saldo que vamos usar e atualizar passo a passo dentro do dia
    let runningBankroll = bankroll;

    d.entries.forEach((e, idx) => {
      // define percent (corrigindo último para o ajuste)
      e.percent = perEntryPercent;
      if (idx === d.entries.length - 1) e.percent = round2(e.percent + adjust);

      // calcula valor sugerido **com base no saldo atual (runningBankroll)** — isto é o que resolve a variação após wins
      e.betValue = round2((e.percent / 100) * runningBankroll);

      // se já houver resultado registrado, atualiza o runningBankroll imediatamente
      if (e.result === "win") {
        const payout = round2(e.betValue * PAYOUT);
        runningBankroll = round2(runningBankroll - e.betValue + payout);
      } else if (e.result === "loss") {
        runningBankroll = round2(runningBankroll - e.betValue);
      }
      // se resultado ainda não registrado, não alteramos runningBankroll (é "futuro")
    });

    // após processar todas as entradas desse dia, o bankroll para o próximo dia é o runningBankroll
    bankroll = runningBankroll;
  }

  saveState(state);
}

// Calcula o saldo atual (após aplicar as mudanças de todos os dias, partindo do initialBankroll)
function computeCurrentBankroll() {
  let b = state.config.initialBankroll;
  // days é um array onde o elemento 0 é o dia mais recente; para aplicar em ordem cronológica, iterar do último ao primeiro
  const daysChrono = state.days.slice().reverse();
  daysChrono.forEach((day) => {
    const res = computeDayResults(day, b);
    b = res.finalBalance;
  });
  return round2(b);
}

/* ---------- Renderização ---------- */

function loadIntoForm() {
  initialBankrollEl.value = state.config.initialBankroll;
  defaultPercentEl.value = state.config.defaultPercent;
  maxMartingaleEl.value = state.config.maxMartingale;
  colorsPerDayEl.value = state.config.colorsPerDay;

  // set date default to today
  dayDateEl.value = new Date().toISOString().slice(0, 10);
  dayEntriesCountEl.value = state.config.colorsPerDay;
}

function renderDayList() {
  dayListContainer.innerHTML = "";
  if (state.days.length === 0) {
    dayListContainer.innerHTML = `<p class="help">Nenhum dia registrado ainda. Crie um dia acima para começar.</p>`;
    return;
  }

  // Render cada dia com controls para editar apostas
  state.days.forEach((day, dayIdx) => {
    const div = document.createElement("div");
    div.className = "day-card";
    div.innerHTML = `
      <div class="day-header">
        <div>
          <strong>${day.date}</strong>
          <div class="day-meta">${day.entries.length} apostas • Martingale: ${
      day.useMartingale ? "Sim" : "Não"
    }</div>
        </div>
        <div>
          <button class="small-btn" data-action="toggle-${
            day.id
          }">Editar</button>
          <button class="small-btn" data-action="remove-${
            day.id
          }">Remover</button>
        </div>
      </div>
      <div class="day-body" id="body-${
        day.id
      }" style="display:none; margin-top:8px;">
        <table class="bets-table">
          <thead><tr><th>Label</th><th>%</th><th>Valor (R$)</th><th>Resultado</th><th>Ações</th></tr></thead>
          <tbody id="tbody-${day.id}"></tbody>
        </table>
        <div style="margin-top:8px;">
          <label>Observação:</label>
          <input type="text" id="note-${day.id}" value="${
      day.note || ""
    }" style="width:100%; padding:8px; border-radius:8px; background:transparent; border:1px solid rgba(255,255,255,0.03); color:var(--text);" />
        </div>
      </div>
    `;
    dayListContainer.appendChild(div);

    // Add rows for bets
    const tbody = document.getElementById(`tbody-${day.id}`);
    day.entries.forEach((e, ei) => {
      const tr = document.createElement("tr");
      tr.innerHTML = `
        <td><input data-day="${
          day.id
        }" data-entry="${ei}" data-field="label" value="${
        e.label
      }" style="width:130px; padding:6px; border-radius:6px; background:transparent; border:1px solid rgba(255,255,255,0.03); color:var(--text);" /></td>
        <td><input data-day="${
          day.id
        }" data-entry="${ei}" data-field="percent" type="number" value="${
        e.percent
      }" style="width:70px; padding:6px; border-radius:6px; background:transparent; border:1px solid rgba(255,255,255,0.03); color:var(--text);" /></td>
        <td><input data-day="${
          day.id
        }" data-entry="${ei}" data-field="betValue" type="number" step="0.01" value="${
        e.betValue || ""
      }" style="width:120px; padding:6px; border-radius:6px; background:transparent; border:1px solid rgba(255,255,255,0.03); color:var(--text);" /></td>
        <td>
          <select data-day="${day.id}" data-entry="${ei}" data-field="result">
            <option value="">—</option>
            <option value="win" ${
              e.result === "win" ? "selected" : ""
            }>WIN</option>
            <option value="loss" ${
              e.result === "loss" ? "selected" : ""
            }>LOSS</option>
          </select>
        </td>
        <td>
          <button class="small-btn" data-action="apply-${
            day.id
          }-${ei}">Salvar</button>
        </td>
      `;
      tbody.appendChild(tr);
    });

    // Event delegation: toggle body / remove day
    div
      .querySelector(`[data-action="toggle-${day.id}"]`)
      .addEventListener("click", () => {
        const body = document.getElementById(`body-${day.id}`);
        body.style.display = body.style.display === "none" ? "block" : "none";
      });
    div
      .querySelector(`[data-action="remove-${day.id}"]`)
      .addEventListener("click", () => {
        if (!confirm("Remover este dia?")) return;
        state.days = state.days.filter((d) => d.id !== day.id);
        saveState(state);
        render();
      });

    // Note save
    document
      .getElementById(`note-${day.id}`)
      .addEventListener("change", (e) => {
        const v = e.target.value;
        const d = state.days.find((x) => x.id === day.id);
        if (d) {
          d.note = v;
          saveState(state);
        }
      });

    // inputs salvar
    tbody.querySelectorAll("input, select").forEach((inp) => {
      inp.addEventListener("change", (ev) => {
        const dayId = ev.target.getAttribute("data-day");
        const entryIndex = parseInt(ev.target.getAttribute("data-entry"));
        const field = ev.target.getAttribute("data-field");
        const d = state.days.find((x) => x.id === dayId);
        if (!d) return;
        const entry = d.entries[entryIndex];
        if (!entry) return;

        if (field === "label") {
          entry.label = ev.target.value;
        } else if (field === "percent") {
          entry.percent = Number(ev.target.value) || 0;
          // atualiza betValue desta entrada com base no bankroll no início DO DIA
          let bankrollBefore = state.config.initialBankroll;
          const daysChrono = state.days
            .slice()
            .sort((a, b) => a.date.localeCompare(b.date));
          for (const dd of daysChrono) {
            if (dd.id === d.id) break;
            const res = computeDayResults(dd, bankrollBefore);
            bankrollBefore = res.finalBalance;
          }
          entry.betValue = round2((entry.percent / 100) * bankrollBefore);
        } else if (field === "betValue") {
          entry.betValue = round2(Number(ev.target.value) || 0);
        } else if (field === "result") {
          entry.result = ev.target.value || null;
        }

        saveState(state);

        // recalcula todas as entradas futuras e intra-dia com base nos resultados atuais
        recalcAllEntryValues();

        // atualização completa da UI (tabela, stats, gráfico)
        render();
      });
    });
  });
}

/* Gráfico com Chart.js */
function generateProjection() {
  const tableBody = document.querySelector("#projectionTable tbody");
  tableBody.innerHTML = "";

  const initial = state.config.initialBankroll;
  const dailyPercent = state.config.defaultPercent / 100; // % ao dia
  let balance = initial;

  const today = new Date();
  const currentRealBank = computeCurrentBankroll(); // banca atual real

  const labels = [];
  const data = [];

  for (let i = 1; i <= 30; i++) {
    const date = new Date(today);
    date.setDate(today.getDate() + i);

    // crescimento simples: saldo * (1 + dailyPercent)
    balance = round2(balance * (1 + dailyPercent));

    // guarda para gráfico
    labels.push(`Dia ${i}`);
    data.push(balance);

    // monta linha da tabela
    const tr = document.createElement("tr");
    tr.innerHTML = `
      <td>${i}</td>
      <td>${date.toLocaleDateString("pt-BR")}</td>
      <td>${fmt(balance)}</td>
    `;

    // se já atingiu ou passou, fica verde
    if (currentRealBank >= balance) {
      tr.classList.add("reached");
    }

    tableBody.appendChild(tr);
  }

  // Atualiza gráfico com a projeção
  const chartData = {
    labels,
    datasets: [
      {
        label: "Projeção de 30 dias",
        data,
        borderWidth: 2,
        tension: 0.25,
        fill: true,
        backgroundColor: "rgba(0,230,168,0.08)",
        borderColor: "rgba(0,230,168,0.95)",
        pointRadius: 4,
      },
    ],
  };

  if (balanceChart) {
    balanceChart.data = chartData;
    balanceChart.update();
  } else {
    balanceChart = new Chart(balanceChartEl.getContext("2d"), {
      type: "line",
      data: chartData,
      options: {
        responsive: true,
        maintainAspectRatio: false,
        scales: {
          y: {
            beginAtZero: false,
            ticks: {
              callback: function (value) {
                return value.toLocaleString("pt-BR", {
                  style: "currency",
                  currency: "BRL",
                });
              },
            },
          },
        },
        plugins: {
          legend: { display: false },
        },
      },
    });
  }
}

/* Resumo textual (estatísticas) */
function renderSummary() {
  // Valores principais
  statInitial.textContent = fmt(state.config.initialBankroll);
  const current = computeCurrentBankroll();
  statCurrent.textContent = fmt(current);
  statDays.textContent = state.days.length;

  // ROI aproximado: (current - initial)/initial
  const roi =
    state.config.initialBankroll > 0
      ? ((current - state.config.initialBankroll) /
          state.config.initialBankroll) *
        100
      : 0;
  statROI.textContent = round2(roi) + "%";
}

/* Render geral */
function render() {
  loadIntoForm();
  renderDayList();
  renderSummary();
  generateProjection();
  updateChart();
}

/* ---------- Inicializar app ---------- */

render();

/* ---------- Notas Finais (comentários para você) ----------
 - Onde mudar payout (ex.: 1.98):
    procurar "1.98" no arquivo app.js. No mundo real o payout varia por cor/odds; se souber odds exatas, substitua.

 - Estratégia martingale:
    implementada uma versão simplificada (dobra). Você pode ajustar a fórmula de multiplicador em computeDayResults.

 - Valores base de aposta:
    as apostas são calculadas como percentual da banca no início do dia (mais previsível para planilhas).
    Se preferir que cada aposta seja % da banca "no momento", a lógica deve ser alterada.

 - Persistência:
    tudo salvo no localStorage do navegador sob a chave blaze_manager_v1. Remover storage ou usar "Resetar Tudo" para limpar.

 - Export/Import:
    exporta todas as apostas para CSV e reimporta (formato esperado é o do export gerado aqui).

 - Extensões possíveis:
    * Simulações (Monte Carlo) para avaliar chance de ruína.
    * Perfis de estratégia (conservador/agressivo).
    * Avisos quando a banca cair abaixo de X% do inicial.
    * Ajuste dinâmico do % por entrada conforme série de perdas.
-------------------------------------------------------------- */
