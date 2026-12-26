# Clarifying Questions

Questions to align scope, deployment, and evaluation criteria before investing deeply in implementation:

1. **Time-box expectation (4–6h vs. 48h):** Should this prototype be scoped as a tight 4–6 hour engineering exercise (prioritizing the core SFU + simulcast flow and minimal UI), or a fuller 48-hour take-home with extra polish and edge-case handling?
2. **Public URL vs. local demo:** Do you expect a deployed, publicly reachable demo URL (with TLS, public TURN, and announced IP configured), or is a reproducible local demo (`npm run dev` with 3+ browser tabs) sufficient?
3. **Managed SFU allowed?** Is a managed SFU (e.g., LiveKit Cloud, Daily, Cloudflare Calls) acceptable, or is self-hosting `mediasoup` specifically preferred to demonstrate lower-level WebRTC and SFU mechanics?
4. **Free TURN tier allowed?** Is using a third-party free TURN tier (e.g., Metered) with server-side ephemeral credentials acceptable for verifying relay fallback and `iceTransportPolicy: 'relay'`, or should TURN be self-hosted (e.g., `coturn` in Docker)?
5. **Preferred deliverable format:** Would you like a git repository link with step-by-step run instructions, a short recorded demo video showing simulcast layer switching and stats, a slide deck/memo walkthrough, or a combination?
6. **Evaluation basis:** Will the submission be evaluated primarily by running the prototype directly, reviewing the code and architecture memo in a live walkthrough, or both?

---

If there is no reply within a few hours, I will proceed using the assumptions documented in [ARCHITECTURE_MEMO.md](./ARCHITECTURE_MEMO.md) (self-hosted single-worker `mediasoup`, local reproducible demo with 3+ peers, Metered/HMAC server-side TURN with static fallback, desktop/broadband profile, no E2EE in v1) and record any further choices in [DECISIONS.md](./DECISIONS.md).
