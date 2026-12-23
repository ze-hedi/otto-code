# Runtime pods: known ways they can break

These are fine for a minimal setup (low traffic, resources sized right).
Watch the **must remember** ones.

## Must remember

| # | Issue | What happens | What to do |
|---|---|---|---|
| 1 | Rebuilt image not picked up | Tag is `:latest`, never pulled, so the old code keeps running without any error | After every build: `kind load docker-image otto-runtime:latest`, then restart the pods |
| 2 | Pod restart loses running jobs | Run status (taxonomy runs, signal runs) is kept only in memory. A restart stops the job and the UI shows "idle"; a signal can be left with only some of its results saved | Run the job again |
| 3 | Eval pod never stops | Once started, it runs until stopped by hand | Stop it from the UI when done |

## Good to know

| # | Issue | What happens | Fix later |
|---|---|---|---|
| 4 | No liveness probe | A frozen pod is taken out of traffic (readiness) but never restarted | Add a `livenessProbe` on `/healthz` |
| 5 | No resource limits | Big LLM jobs or huge sessions can fill the kind node's memory; the OOM killer may kill the other pod | Add `resources.requests/limits` |
| 6 | Both pods share one folder | Fine today: main writes sessions + `meta.json`; eval writes `.notes` + `.otto-eval`. Writing the same file from both would overwrite changes | Keep one writer per file |
| 7 | Project folder missing | Mount uses `type: Directory`; the pod stays in `ContainerCreating`, and the UI times out after about 2 min | Don't move or delete project folders while their pods exist |
| 8 | Backend unreachable | Pods call the fixed address `172.20.0.1:4000`. If the kind network changes or the backend is down, every `/internal` call fails | Check `CONTROL_PLANE_URL` and the backend |
| 9 | Secret missing or wrong | Missing `otto-runtime-secrets` → `CreateContainerConfigError`; wrong token → 401 on every call | Recreate the secret |
| 10 | LLM provider errors | Jobs fail; nothing crashes (e.g. Anthropic "credit balance too low") | Pick another model or top up |
| 11 | Pod stuck on `Pulling image` | A pod started before its image was loaded makes the kubelet pull from the registry, which never connects here (proxy). Pulls run one at a time, so it blocks every later pod, even with the image loaded | `kind load` the image, then `docker exec kind-control-plane systemctl restart kubelet` (running pods keep running) |

## Quick debug

```bash
kubectl -n otto get pods                 # status
kubectl -n otto describe pod <pod>       # why it won't start
kubectl -n otto logs <pod>               # app errors
kubectl -n otto rollout restart deploy   # restart all pods
```
