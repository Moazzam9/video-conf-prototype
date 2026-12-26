/**
 * Recomputes every cell of the N=10 and N=50 bandwidth tables in
 * docs/ARCHITECTURE_MEMO.md and asserts the expected figures match.
 *
 * Usage: node scripts/verify-bandwidth-math.mjs
 */

const BITRATES = {
  low: 0.15, // 180p @ 0.15 Mbps
  mid: 0.6, // 360p @ 0.6 Mbps
  high: 2.0, // 720p @ 2.0 Mbps
};

const SIMULCAST_UPLOAD = round(BITRATES.low + BITRATES.mid + BITRATES.high);
const PARTICIPANT_COUNTS = [10, 50];

function round(value, decimals = 2) {
  const factor = 10 ** decimals;
  return Math.round(value * factor) / factor;
}

function fmtMbps(mbps) {
  if (mbps >= 1000) {
    return `${mbps.toLocaleString('en-US', { maximumFractionDigits: 2 })} Mbps (${round(mbps / 1000, 2)} Gbps)`;
  }
  return `${round(mbps, 2)} Mbps`;
}

function computeTable(n) {
  const peers = n - 1;
  const thumbnailPeers = n - 2; // 1 active speaker @ 720p, remaining N-2 peers @ 180p

  const sfusimDownload = round(BITRATES.high + thumbnailPeers * BITRATES.low);

  return [
    {
      topology: 'Mesh',
      upload: round(peers * BITRATES.high),
      uploadFormula: `(${n} - 1) × ${BITRATES.high}`,
      download: round(peers * BITRATES.high),
      downloadFormula: `(${n} - 1) × ${BITRATES.high}`,
      egress: 0,
      egressFormula: '0 (P2P media)',
    },
    {
      topology: 'SFU naive',
      upload: BITRATES.high,
      uploadFormula: `1 × ${BITRATES.high}`,
      download: round(peers * BITRATES.high),
      downloadFormula: `(${n} - 1) × ${BITRATES.high}`,
      egress: round(n * peers * BITRATES.high),
      egressFormula: `${n} × ${peers} × ${BITRATES.high}`,
    },
    {
      topology: 'SFU simulcast + selective forwarding',
      upload: SIMULCAST_UPLOAD,
      uploadFormula: `${BITRATES.low} + ${BITRATES.mid} + ${BITRATES.high}`,
      download: sfusimDownload,
      downloadFormula: `1 × ${BITRATES.high} + ${thumbnailPeers} × ${BITRATES.low}`,
      egress: round(n * sfusimDownload),
      egressFormula: `${n} × ${sfusimDownload}`,
    },
    {
      topology: 'MCU',
      upload: BITRATES.high,
      uploadFormula: `1 × ${BITRATES.high}`,
      download: BITRATES.high,
      downloadFormula: `1 × ${BITRATES.high}`,
      egress: round(n * BITRATES.high),
      egressFormula: `${n} × ${BITRATES.high}`,
    },
  ];
}

const EXPECTED = {
  10: {
    Mesh: { upload: 18, download: 18, egress: 0 },
    'SFU naive': { upload: 2, download: 18, egress: 180 },
    'SFU simulcast + selective forwarding': { upload: 2.75, download: 3.2, egress: 32 },
    MCU: { upload: 2, download: 2, egress: 20 },
  },
  50: {
    Mesh: { upload: 98, download: 98, egress: 0 },
    'SFU naive': { upload: 2, download: 98, egress: 4900 },
    'SFU simulcast + selective forwarding': { upload: 2.75, download: 9.2, egress: 460 },
    MCU: { upload: 2, download: 2, egress: 100 },
  },
};

let failures = 0;

for (const n of PARTICIPANT_COUNTS) {
  console.log(`\n=== N = ${n} ===`);
  const rows = computeTable(n);

  for (const row of rows) {
    console.log(
      `${row.topology.padEnd(36)} | up: ${row.uploadFormula} = ${fmtMbps(row.upload)} | down: ${row.downloadFormula} = ${fmtMbps(row.download)} | egress: ${row.egressFormula} = ${fmtMbps(row.egress)}`,
    );

    const exp = EXPECTED[n]?.[row.topology];
    if (!exp) {
      console.error(`  FAIL: missing expected entry for N=${n}, ${row.topology}`);
      failures++;
      continue;
    }

    for (const metric of ['upload', 'download', 'egress']) {
      if (row[metric] !== exp[metric]) {
        console.error(
          `  FAIL: N=${n} ${row.topology} ${metric}: got ${row[metric]}, expected ${exp[metric]}`,
        );
        failures++;
      }
    }
  }

  const mesh = rows[0];
  const sfuNaive = rows[1];
  const sfuSim = rows[2];

  if (sfuNaive.download !== mesh.download) {
    console.error(`  FAIL: N=${n} SFU naive download should equal Mesh download`);
    failures++;
  }

  const dlSavingsPct = round(((sfuNaive.download - sfuSim.download) / sfuNaive.download) * 100, 1);
  const egressSavingsPct = round(((sfuNaive.egress - sfuSim.egress) / sfuNaive.egress) * 100, 1);
  const uploadOverheadPct = round(((sfuSim.upload - sfuNaive.upload) / sfuNaive.upload) * 100, 1);

  console.log(
    `Checks (N=${n}): SFU naive download == Mesh download (${fmtMbps(sfuNaive.download)}); ` +
      `simulcast upload overhead +${uploadOverheadPct}%, download savings -${dlSavingsPct}%, ` +
      `server egress savings -${egressSavingsPct}%`,
  );
  console.log(
    `Ingress (N=${n}): SFU naive = ${fmtMbps(n * BITRATES.high)}, ` +
      `SFU simulcast = ${fmtMbps(round(n * SIMULCAST_UPLOAD))}, ` +
      `MCU = ${fmtMbps(n * BITRATES.high)}`,
  );
}

console.log('\n=== Gallery pagination note (N=50, 1×720p + 12×180p visible) ===');
const paginatedDl = round(BITRATES.high + 12 * BITRATES.low);
console.log(
  `Client download = 1 × 2.0 + 12 × 0.15 = ${fmtMbps(paginatedDl)}; ` +
    `Server egress = 50 × ${paginatedDl} = ${fmtMbps(round(50 * paginatedDl))}`,
);

if (failures > 0) {
  console.error(`\nVerification FAILED with ${failures} mismatch(es).`);
  process.exit(1);
}

console.log('\nVerification PASSED: all computed values match docs/ARCHITECTURE_MEMO.md.');
