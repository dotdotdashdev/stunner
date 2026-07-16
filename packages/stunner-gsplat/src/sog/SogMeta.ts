export type SogMeta = {
  version: number;
  count: number;
  means: {
    mins: [number, number, number];
    maxs: [number, number, number];
    files: [string, string];
  };
  scales: {
    codebook: number[];
    files: [string];
  };
  quats: {
    files: [string];
  };
  sh0: {
    codebook: number[];
    files: [string];
  };
  shN: {
    count: number;
    bands: number;
    codebook: number[];
    files: string[];
  };
};

export function parseSogMeta(json: string): SogMeta {
  const parsed = JSON.parse(json) as {
    version?: number;
    count?: number;
    means?: {
      mins?: number[];
      maxs?: number[];
      files?: string[];
    };
    scales?: {
      codebook?: number[];
      files?: string[];
    };
    quats?: {
      files?: string[];
    };
    sh0?: {
      codebook?: number[];
      files?: string[];
    };
    shN?: {
      count?: number;
      bands?: number;
      codebook?: number[];
      files?: string[];
    };
  };

  if (!parsed.version || !parsed.count || !parsed.means || !parsed.scales || !parsed.quats || !parsed.sh0 || !parsed.shN) {
    throw new Error('Incomplete SOG metadata.');
  }

  return {
    version: parsed.version,
    count: parsed.count,
    means: {
      mins: [parsed.means.mins?.[0] ?? 0, parsed.means.mins?.[1] ?? 0, parsed.means.mins?.[2] ?? 0],
      maxs: [parsed.means.maxs?.[0] ?? 0, parsed.means.maxs?.[1] ?? 0, parsed.means.maxs?.[2] ?? 0],
      files: [parsed.means.files?.[0] ?? 'means_l.webp', parsed.means.files?.[1] ?? 'means_u.webp'],
    },
    scales: {
      codebook: parsed.scales.codebook ?? [],
      files: [parsed.scales.files?.[0] ?? 'scales.webp'],
    },
    quats: {
      files: [parsed.quats.files?.[0] ?? 'quats.webp'],
    },
    sh0: {
      codebook: parsed.sh0.codebook ?? [],
      files: [parsed.sh0.files?.[0] ?? 'sh0.webp'],
    },
    shN: {
      count: parsed.shN.count ?? 0,
      bands: parsed.shN.bands ?? 0,
      codebook: parsed.shN.codebook ?? [],
      files: parsed.shN.files ?? [],
    },
  };
}
