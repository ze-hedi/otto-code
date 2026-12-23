# Kubernetes notes — moving otto-backend into kind

## Objects

| Object | What it is |
|---|---|
| **Pod** | One or more containers running together. Never written by hand here. |
| **Deployment** | Keeps `replicas` pods running from a `template`. Deployment → ReplicaSet → Pods. |
| **ReplicaSet** | Created by the Deployment; does the actual pod counting. |
| **Service** | Stable network entry point to pods, found by **labels**. |
| **ServiceAccount** | Identity ("badge") a pod uses when calling the Kubernetes API. |
| **Role** | List of allowed actions (*what*), in one namespace. |
| **ClusterRole** | Same, cluster-wide / reusable. |
| **RoleBinding** | Gives a Role to a ServiceAccount (*who*). |
| **Secret** | Key/values for sensitive data (tokens, API keys). |
| **ConfigMap** | Key/values for plain settings. |
| **PVC / PV** | Request for storage / the actual storage. |

## YAML basics

- `apiVersion` = **group/version**. `apps/v1` → group `apps`. `v1` alone → core group (`""`).
- `kind` is case-sensitive (`Deployment`, not `deployment`).
- `- ` starts a list item. `ports`, `containers`, `rules`, `envFrom` are lists.
- `---` separates several objects in one file.
- Indentation is meaning: a key under the wrong parent is silently ignored or rejected.

## How objects link together

```
Network:      Service --(selector labels)--> Pods
Permissions:  Role -> RoleBinding -> ServiceAccount --(serviceAccountName)--> Pods
Config:       Secret / ConfigMap --(envFrom)--> container env variables
```

- **Labels** (dynamic): Service `selector` and Deployment `selector.matchLabels` must match the
  pod template `labels`.
- **Names** (exact): RoleBinding `subjects` / `roleRef`, `serviceAccountName`, `envFrom` refs.
- Pod names don't matter (they're random: `otto-backend-7d9f8c-x2k4p`).

## Services and ports

| Type | Reachable from |
|---|---|
| **ClusterIP** (default) | Inside the cluster only: `otto-backend.otto.svc:4000` |
| **NodePort** | ClusterIP **+** a port on every node: `nodeIP:30100` (30000–32767) |

- `port` → what clients call on the Service.
- `targetPort` → the port the app listens on in the container.
- `nodePort` → fixed port on each node (random if omitted).
- `EXPOSE` / `containerPort` are documentation; the app's `listen(PORT)` decides the real port.
- On Linux, kind node IPs (172.18.x.x) are reachable from the host.

## Deployment

- `replicas` = desired number of pods; the controller makes it true.
- **Scale** (`deployments/scale`) changes `replicas` without redeploying.
  - otto uses it to stop (0) / start (1) projects.
  - `kubectl scale deployment X --replicas=5` → horizontal scaling. HPA automates it.
- `strategy: Recreate` → old pod killed before new one starts (never two backends at once).
- `imagePullPolicy`:
  - `Always` → always contact the registry (default for `:latest`).
  - `IfNotPresent` → use the node's copy if there (needed with `kind load`).
  - `Never` → local only.

## RBAC

Each rule = **apiGroups** + **resources** + **verbs**. Anything not listed is denied (403).

| verb | kubectl equivalent |
|---|---|
| get | `kubectl get deploy X` |
| list | `kubectl get deploy` |
| create | `kubectl create` |
| update | `kubectl replace` |
| patch | `kubectl patch` |
| delete | `kubectl delete` |
| watch | `kubectl get -w` |

otto-backend needs:
- `apps` / `deployments`: get, create, update, delete
- `apps` / `deployments/scale`: update
- `""` / `services`: get, create, delete

RBAC controls actions on **objects** in the API, not traffic through a Service.

## Images

- Registry is part of the image name: `otto-backend:latest` = `docker.io/library/otto-backend:latest`.
- Pulling = downloading from the registry. Nothing to configure on containerd.
- Each node has its own image store (containerd). `kind load` copies into every node.
- Forgot `kind load` → `ErrImagePull` → `ImagePullBackOff`.
- On the cloud: push to a registry instead.
- Build context = everything sent to the daemon; `.dockerignore` at the context root trims it.
  The legacy builder (no buildx) ignores `<Dockerfile>.dockerignore`.

## Secrets vs ConfigMaps

Identical inside the container (both become env variables). The difference is outside:
Secrets are hidden in `describe`, can be encrypted in etcd, locked by RBAC, kept in memory when
mounted. Never bake `.env` into an image. Never commit Secret YAML (base64 ≠ encryption).

Env variables are read at pod start → after changing them: `kubectl rollout restart`.

## Commands

```bash
# Images
docker build -f web_app/backend/Dockerfile -t otto-backend:latest .
docker images                                        # images on the Docker daemon
kind load docker-image otto-backend:latest           # --name <cluster> if not "kind"
docker exec kind-control-plane crictl images         # images on the kind node
kind get clusters

# Apply / check
kubectl apply -f file.yaml
kubectl apply --dry-run=server -f file.yaml          # validate against the API server
kubectl get all -n otto                              # pods, deploy, rs, svc only
kubectl get deploy,svc,pods,sa,role,rolebinding,secret,configmap -n otto
kubectl get <kind> <name> -n otto -o yaml            # see any object as YAML
kubectl api-resources                                # kinds + their apiVersion

# Debug
kubectl describe pod <pod> -n otto                   # Events: pulls, scheduling, probes
kubectl logs -n otto deploy/otto-backend             # app output
kubectl auth can-i create deployments -n otto \
  --as=system:serviceaccount:otto:otto-backend       # test RBAC

# Secrets / config
kubectl create secret generic otto-backend-secrets -n otto --from-env-file=.env
kubectl create configmap otto-backend-config -n otto \
  --from-literal=MONGO_URI=mongodb://172.18.0.1:27017 \
  --from-literal=HOST_PLAYGROUND_ROOT=/home/bouchehdahed
kubectl create configmap X --from-literal=... --dry-run=client -o yaml > x.yaml  # generate YAML

# Operate
kubectl scale deployment X -n otto --replicas=0
kubectl rollout restart deploy/otto-backend -n otto
```

`kubectl create` = imperative (no file). `kubectl apply -f` = declarative (file). Same result.

## Apply order for otto-backend

1. Build image → `kind load`
2. ServiceAccount
3. RBAC (Role + RoleBinding)
4. Secret + ConfigMap
5. Deployment + Service (NodePort 30100)
6. Code: main Mongo URI from env, project Services → ClusterIP + DNS URLs, rebuild, rollout restart
7. Delete old NodePort project Services so they're recreated as ClusterIP

## Still to do for production

Storage (PVCs + backups instead of hostPath), Ingress + TLS, image registry, agent isolation
(NetworkPolicies, resource limits), observability, auth.
