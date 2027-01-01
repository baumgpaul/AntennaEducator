# ============================================================================
# Optimizer Lab (preview; var.enable_optimizer, default false = nothing, $0)
# ============================================================================
# Optimization runs (backend/optimizer/runs.py) go on in the background: the
# solver Lambda runs a chunk of up to 12 min, writes a checkpoint to S3
# (results/optrun-<id>/) and queues the next chunk until the run stops.
# Chunks go through the jobs queue (async_jobs.tf); the handler tells them from
# solve jobs by their message. A run has one chunk queued or running at a time
# and only admins start runs, so they need no queue of their own: a second
# queue cost ~260k idle long polls a month and pushed SQS past 85% of its free
# tier (AWS alert e-mails). Needs async_jobs = "lambda".
#
# Cost (a few admins, e.g. 20 runs of ~5 min a month):
#   SQS     a few hundred messages on the jobs queue             -> ~$0.00
#   Lambda  2 GB x 6000 s = 12k GB-s (within the free tier, else ~$0.20)
#   S3      ~1 MB per run, deleted after 90 days                 -> ~$0.00
#   DynamoDB a few thousand writes                               -> ~$0.01

locals {
  optimizer = var.enable_optimizer
}

# Optimizer chunks ride on the jobs queue, which exists only with async jobs
resource "terraform_data" "optimizer_needs_jobs_queue" {
  count = local.optimizer ? 1 : 0
  lifecycle {
    precondition {
      condition     = local.async_jobs
      error_message = "enable_optimizer = true needs async_jobs = \"lambda\" (runs use the jobs queue)."
    }
  }
}
