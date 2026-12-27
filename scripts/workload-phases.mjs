import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

const root = process.argv[2];
assert.ok(
  root,
  "usage: node scripts/workload-phases.mjs <phase-run-directory>",
);
const expectedModes =
  process.argv[3] === "--phase-low"
    ? ["low"]
    : process.argv[3] === "--phase-pair"
      ? ["normal", "low"]
      : ["normal", "low", "low", "normal", "normal", "low"];
const expectedDigest =
  "479cf346d6d99e6807ed824605bcf45c1fde399128a0908bf8557ba4e129530a";

function marks(log, name) {
  return [
    ...log.matchAll(new RegExp("^Smoke step " + name + " (.+)$", "gm")),
  ].map((m) => JSON.parse(m[1]));
}

function ms(from, to) {
  assert.ok(
    Number.isSafeInteger(from) &&
      from > 0 &&
      Number.isSafeInteger(to) &&
      to >= from,
    "invalid or unordered timestamps: " + from + " → " + to,
  );
  return to - from;
}

function metric(values) {
  const sorted = values.filter((value) => value !== null).sort((a, b) => a - b);
  const count = sorted.length;
  const middle = Math.floor(count / 2);
  return {
    count,
    median: count
      ? (sorted[Math.floor((count - 1) / 2)] + sorted[middle]) / 2
      : null,
    max: count ? sorted[count - 1] : null,
  };
}

function pullTimings(input) {
  const { pulls, startReply, dataReply, server } = input;
  if (!pulls) return {};
  assert.equal(pulls.length, server.Pulls.length);
  assert.equal(
    pulls.reduce((rows, pull) => rows + pull.rows, 0),
    400,
  );
  const ready = server.Ready;
  const afterReady = (from, to) =>
    ms(Math.max(ready, from), Math.max(ready, to));
  const delivery = {
    awaitStartReply: Math.max(0, startReply - ready),
    frontend: 0,
    bridgeIn: 0,
    goBeforeWait: 0,
    goWait: 0,
    goFinish: 0,
    bridgeOut: 0,
  };
  let previous = startReply;
  const transfers = pulls.map(({ sent, reply, rows, done }, index) => {
    const { Enter, Waiting, Unblocked, Exit, Batches } = server.Pulls[index];
    assert.equal(Batches, 1);
    assert.equal(done, index === pulls.length - 1);
    const timings = {
      frontend: ms(previous, sent),
      bridgeIn: ms(sent, Enter),
      goBeforeWait: ms(Enter, Waiting),
      goWait: ms(Waiting, Unblocked),
      goFinish: ms(Unblocked, Exit),
      bridgeOut: ms(Exit, reply),
    };
    delivery.frontend += afterReady(previous, sent);
    delivery.bridgeIn += afterReady(sent, Enter);
    delivery.goBeforeWait += afterReady(Enter, Waiting);
    delivery.goWait += afterReady(Waiting, Unblocked);
    delivery.goFinish += afterReady(Unblocked, Exit);
    delivery.bridgeOut += afterReady(Exit, reply);
    previous = reply;
    return { rows, done, timings };
  });
  assert.equal(previous, dataReply);
  assert.equal(
    Object.values(delivery).reduce((a, b) => a + b),
    ms(ready, dataReply),
  );
  return {
    transfers,
    pullStages: {
      ...delivery,
      publishToReply: ms(ready, dataReply),
      calls: transfers.length,
    },
  };
}

function nativePulls(log) {
  return new Map(
    [...log.matchAll(/^Wails pull (\S+) ((?:\d+ ){8}\d+)$/gm)].map(
      ([, id, stamps]) => [id, stamps.split(" ").map(Number)],
    ),
  );
}

function bridgeTimings(input, native) {
  if (!native.size) return {};
  assert.equal(input.responses.length, input.pulls.length);
  return {
    bridge: input.responses.map(({ id, headers, parseStart, parseEnd }, i) => {
      const stamps = native.get(id);
      assert.ok(stamps, "missing WKURLSchemeTask timing: " + id);
      const [
        logStart,
        logEnd,
        headerStart,
        encodeStart,
        encodeEnd,
        writeEnd,
        bytes,
        finishStart,
        finishEnd,
      ] = stamps;
      const { Exit } = input.server.Pulls[i];
      return {
        bytes,
        toDebug: ms(Exit, logStart),
        debugEncode: ms(logStart, logEnd),
        afterDebug: ms(logEnd, headerStart),
        sendHeaders: ms(headerStart, encodeStart),
        responseEncode: ms(encodeStart, encodeEnd),
        sendData: ms(encodeEnd, writeEnd),
        beforeFinish: ms(writeEnd, finishStart),
        finish: ms(finishStart, finishEnd),
        fetchHeaders: ms(headerStart, headers),
        jsonAwait: ms(parseStart, parseEnd),
        // WebKit may schedule JS before the native didFinish call returns.
        finishToJSON: parseEnd - finishEnd,
        promiseTail: ms(parseEnd, input.pulls[i].reply),
      };
    }),
  };
}

function readRound(mode, index) {
  const name = "round-" + (index + 1) + "-" + mode;
  const dir = path.join(root, name);
  const log = fs.readFileSync(path.join(dir, "native.log"), "utf8");
  const policy = mode === "low" ? 1 : 0;
  assert.match(log, /^Native smoke passed$/m, name);
  for (const event of [
    "Priority lowered",
    "Priority restored under background policy",
  ]) {
    assert.match(
      log,
      new RegExp("^" + event + " \\d+ value=" + policy + "$", "m"),
      name,
    );
  }
  assert.doesNotMatch(log, /Priority cleared/);
  assert.match(log, /^Priority cancelled export absent \d+$/m);
  assert.equal(
    fs.readFileSync(path.join(dir, "export.sha256"), "utf8").trim(),
    expectedDigest,
  );
  const backup = log.match(/^Mixed backup verified rows=50000 wallMS=(\d+)$/m);
  assert.ok(backup, name);
  const cancel = log.match(/^Priority cancel requested rows=(\d+) at=(\d+)$/m);
  const settled = log.match(
    /^Smoke step Priority cancellation settled (\d+)$/m,
  );
  assert.ok(cancel && settled && +cancel[1] > 0 && +cancel[1] < 10000000, name);
  const cancelToReplyMS = ms(+cancel[2], +settled[1]);
  const observedOverlap = log.match(
    /^Mixed overlap samples bulk\+maintenance=(\d+) withQuery=(\d+) withTwoQueries=(\d+)$/m,
  );
  assert.ok(observedOverlap, name + ": missing concurrent workload samples");
  assert.ok(
    +observedOverlap[2] > 0,
    name + ": no query overlapped both background tasks",
  );
  const helpers = [
    ...log.matchAll(
      /^Mixed system pressure load=cpu cores=(\d+) readers=0 wallUS=(\d+) cpuUS=(\d+) diskRead=\d+ blocks=(\d+) reads=0 startedAt=(\d+) endedAt=(\d+)$/gm,
    ),
  ];
  assert.equal(helpers.length, 2);
  const pressure = helpers.map(
    ([, cores, wallUS, cpuUS, blocks, began, ended]) => {
      assert.equal(+blocks, +cores * 500000);
      ms(+began, +ended);
      return {
        cores: +cores,
        wallUS: +wallUS,
        cpuUS: +cpuUS,
        blocks: +blocks,
        began: +began,
        ended: +ended,
      };
    },
  );
  const overlapStart = Math.max(...pressure.map((helper) => helper.began));
  const overlapEnd = Math.min(...pressure.map((helper) => helper.ended));
  assert.ok(overlapEnd > overlapStart);
  const inOverlap = (at) => at >= overlapStart && at < overlapEnd;
  const inputs = marks(log, "query-phase");
  const native = nativePulls(log);
  const backupPhases = log.match(/^Mixed backup phases (.+)$/m);
  if (process.env.TP_WORKLOAD_DETAIL === "1")
    assert.ok(native.size && backupPhases, name + ": missing detail");
  assert.equal(inputs.length, 8, name);
  const queries = inputs.map((input) => {
    const {
      side,
      i,
      nativeAt,
      webAt,
      click,
      bridgeSent,
      startReply,
      dataReply,
      dom,
      frame,
      server,
    } = input;
    if (process.env.TP_DROP_THIRD === "1" && i === 3) {
      assert.equal(
        input.attempts.filter((attempt) => attempt.discarded).length,
        1,
      );
      assert.ok(input.responses.every((response) => !response.discarded));
    }
    const { Enter, Registered, Worker, SQLStart, SQLDone, Ready, Delivered } =
      server;
    ms(Registered, startReply);
    return {
      side,
      i,
      submitDuringOverlap: inOverlap(click),
      publishDuringOverlap: inOverlap(Ready),
      replyDuringOverlap: inOverlap(dataReply),
      resultDuringOverlap: inOverlap(dom),
      ...(input.attempts && { attempts: input.attempts }),
      ...pullTimings(input),
      ...bridgeTimings(input, native),
      stages: {
        nativeToWeb: ms(nativeAt, webAt),
        webToClick: ms(webAt, click),
        clickToBridge: ms(click, bridgeSent),
        inbound: ms(bridgeSent, Enter),
        registration: ms(Enter, Registered),
        goroutine: ms(Registered, Worker),
        beforeSQL: ms(Worker, SQLStart),
        SQLAndRows: ms(SQLStart, SQLDone),
        publish: ms(SQLDone, Ready),
        waitDelivery: ms(Ready, Delivered),
        outbound: ms(Delivered, dataReply),
        commit: ms(dataReply, dom),
        frame: frame === null ? null : ms(dom, frame),
        clickToDOM: ms(click, dom),
        nativeToDOM: ms(nativeAt, dom),
      },
    };
  });
  for (const side of ["A", "B"]) {
    assert.deepEqual(
      queries
        .filter((query) => query.side === side)
        .map((query) => query.i)
        .sort((a, b) => a - b),
      [1, 2, 3, 4],
    );
  }
  const [yields] = marks(log, "phase-yields");
  assert.ok(yields, name);
  return {
    name,
    mode,
    backupMS: +backup[1],
    ...(backupPhases && { backupPhases: JSON.parse(backupPhases[1]) }),
    cancelToReplyMS,
    canceledRows: +cancel[1],
    pressure,
    overlapMS: overlapEnd - overlapStart,
    simultaneousSamples: observedOverlap.slice(1).map(Number),
    yields,
    queries,
  };
}

const rounds = expectedModes.map(readRound);
assert.equal(
  new Set(
    rounds.flatMap((round) => round.pressure.map((helper) => helper.blocks)),
  ).size,
  1,
);
if (expectedModes.length === 6) {
  for (const mode of ["normal", "low"]) {
    assert.ok(
      rounds.some(
        (round) => round.mode === mode && round.simultaneousSamples[2] > 0,
      ),
    );
  }
}
const stages = Object.keys(rounds[0].queries[0].stages);
const pullStages = Object.keys(rounds[0].queries[0].pullStages ?? {});
const summary = Object.fromEntries(
  ["normal", "low"].map((mode) => {
    const queries = rounds
      .filter((round) => round.mode === mode)
      .flatMap((round) => round.queries);
    return [
      mode,
      Object.fromEntries(
        [
          ["first", queries.filter((query) => query.i === 1)],
          ["later", queries.filter((query) => query.i > 1)],
        ].map(([kind, group]) => [
          kind,
          {
            count: group.length,
            submitDuringOverlap: group.filter(
              (query) => query.submitDuringOverlap,
            ).length,
            resultDuringOverlap: group.filter(
              (query) => query.resultDuringOverlap,
            ).length,
            stages: Object.fromEntries(
              stages.map((stage) => [
                stage,
                metric(group.map((query) => query.stages[stage])),
              ]),
            ),
            pullStages: Object.fromEntries(
              pullStages.map((stage) => [
                stage,
                metric(group.map((query) => query.pullStages[stage])),
              ]),
            ),
          },
        ]),
      ),
    ];
  }),
);
console.log(JSON.stringify({ rounds, summary }, null, 2));
