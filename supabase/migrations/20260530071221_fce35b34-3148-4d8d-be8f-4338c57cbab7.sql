
CREATE TABLE public.omni_txs (
  txid TEXT PRIMARY KEY,
  sending_address TEXT NOT NULL,
  reference_address TEXT,
  block INTEGER,
  blocktime BIGINT,
  type_int INTEGER,
  type TEXT,
  propertyid BIGINT,
  propertyname TEXT,
  divisible BOOLEAN,
  amount TEXT,
  valid BOOLEAN,
  ispending BOOLEAN NOT NULL DEFAULT false,
  confirmations INTEGER,
  raw JSONB NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX omni_txs_sending_block_idx
  ON public.omni_txs (sending_address, block DESC NULLS FIRST);
CREATE INDEX omni_txs_reference_block_idx
  ON public.omni_txs (reference_address, block DESC NULLS FIRST)
  WHERE reference_address IS NOT NULL;
CREATE INDEX omni_txs_block_idx ON public.omni_txs (block);

CREATE TABLE public.omni_sync_state (
  id INTEGER PRIMARY KEY,
  lowest_scanned INTEGER,
  highest_scanned INTEGER,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

INSERT INTO public.omni_sync_state (id, lowest_scanned, highest_scanned)
VALUES (1, NULL, NULL);

GRANT SELECT ON public.omni_txs TO anon, authenticated;
GRANT ALL ON public.omni_txs TO service_role;
GRANT SELECT ON public.omni_sync_state TO anon, authenticated;
GRANT ALL ON public.omni_sync_state TO service_role;

ALTER TABLE public.omni_txs ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.omni_sync_state ENABLE ROW LEVEL SECURITY;

-- Cache holds public on-chain data. Anyone may read; writes happen
-- server-side via the service role which bypasses RLS.
CREATE POLICY "Anyone can read omni_txs"
  ON public.omni_txs FOR SELECT
  USING (true);

CREATE POLICY "Anyone can read omni_sync_state"
  ON public.omni_sync_state FOR SELECT
  USING (true);
