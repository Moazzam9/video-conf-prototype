import type { types } from 'mediasoup';
import { SIMULCAST_ENCODINGS, VIDEO_CODEC_OPTIONS, type SimulcastEncoding } from './config.js';
import type { SfuLogger } from './worker.js';

function applySimulcastEncodings(
  rtpParameters: types.RtpParameters,
  requestedEncodings?: readonly SimulcastEncoding[],
): types.RtpParameters {
  const targetProfile =
    requestedEncodings && requestedEncodings.length > 0 ? requestedEncodings : SIMULCAST_ENCODINGS;
  const existing = rtpParameters.encodings ?? [];

  const mergedEncodings = targetProfile.map((preset, idx) => {
    const current = existing[idx];
    return {
      ...current,
      scaleResolutionDownBy: preset.scaleResolutionDownBy,
      maxBitrate: preset.maxBitrate,
      ...(preset.rid ? { rid: preset.rid } : {}),
      ...(preset.ssrc !== undefined ? { ssrc: preset.ssrc } : {}),
      ...(preset.rtx ? { rtx: preset.rtx } : {}),
    } as types.RtpEncodingParameters & { scaleResolutionDownBy: number };
  });

  return {
    ...rtpParameters,
    encodings: mergedEncodings,
  };
}

export async function produce(
  transport: types.WebRtcTransport,
  kind: types.MediaKind,
  rtpParameters: types.RtpParameters,
  encodings?: readonly SimulcastEncoding[],
  appData?: Record<string, unknown>,
  logger?: SfuLogger,
): Promise<{ producer: types.Producer; id: string; codecOptions?: typeof VIDEO_CODEC_OPTIONS }> {
  const finalRtpParameters =
    kind === 'video' ? applySimulcastEncodings(rtpParameters, encodings) : rtpParameters;

  const codecOptions = kind === 'video' ? VIDEO_CODEC_OPTIONS : undefined;

  const producer = await transport.produce({
    kind,
    rtpParameters: finalRtpParameters,
    appData: {
      ...appData,
      ...(codecOptions ? { codecOptions } : {}),
    },
  });

  const loggedEncodings = (
    (producer.rtpParameters.encodings ?? []) as Array<
      types.RtpEncodingParameters & { scaleResolutionDownBy?: number }
    >
  ).map((enc) => ({
    rid: enc.rid,
    ssrc: enc.ssrc,
    scaleResolutionDownBy: enc.scaleResolutionDownBy,
    maxBitrate: enc.maxBitrate,
  }));

  logger?.info(
    {
      producerId: producer.id,
      kind: producer.kind,
      type: producer.type,
      encodings: loggedEncodings,
      ...(codecOptions ? { codecOptions } : {}),
    },
    'mediasoup producer created',
  );

  return { producer, id: producer.id, codecOptions };
}
