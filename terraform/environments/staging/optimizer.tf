# ============================================================================
# Optimizer Lab (preview; var.enable_optimizer, default false = nothing, $0)
# ============================================================================
# Optimization runs (backend/optimizer/runs.py) go on in the background: the
# solver Lambda runs a chunk of up to 12 min, writes a checkpoint to S3
# (results/optrun-<id>/) and queues the next chunk until the run stops.
# Runs have their own queue so they never take the slots of the students'
# solve jobs: at most 2 chunks at a time, on 2 extra reserved executions of
# the solver (see module "lambda_solver" in main.tf). Admins only.
#
# Cost (a few admins, e.g. 20 runs of ~5 min a month):
#   SQS     idle long polls of a second queue: ~650k requests/month; with the
#           jobs queue ~1.3 M -> ~0.3 M above the free tier    -> ~$0.12/month
#   Lambda  2 GB x 6000 s = 12k GB-s (within the free tier, else ~$0.20)
#   S3      ~1 MB per run, deleted after 90 days                 -> ~$0.00
#   DynamoDB a few thousand writes                               -> ~$0.01

locals {
  optimizer = var.enable_optimizer
}

resource "aws_sqs_queue" "optimizer_dlq" {
  count                     = local.optimizer ? 1 : 0
  name                      = "antenna-simulator-${var.environment}-optimizer-dlq"
  message_retention_seconds = 345600
}

resource "aws_sqs_queue" "optimizer" {
  count = local.optimizer ? 1 : 0
  name  = "antenna-simulator-${var.environment}-optimizer"
  # Must exceed the worker's timeout (and the run lease, runs.py) or a chunk runs twice
  visibility_timeout_seconds = local.solver_timeout + 60
  message_retention_seconds  = 86400
  receive_wait_time_seconds  = 20
  redrive_policy = jsonencode({
    deadLetterTargetArn = aws_sqs_queue.optimizer_dlq[0].arn
    maxReceiveCount     = 2
  })
}

resource "aws_lambda_event_source_mapping" "optimizer" {
  count            = local.optimizer ? 1 : 0
  event_source_arn = aws_sqs_queue.optimizer[0].arn
  function_name    = module.lambda_solver.function_name
  batch_size       = 1
  scaling_config {
    maximum_concurrency = 2 # the minimum SQS allows; the 2 extra reserved executions
  }
}

resource "aws_iam_role_policy" "solver_optimizer" {
  count = local.optimizer ? 1 : 0
  name  = "solver-optimizer-runs"
  role  = module.lambda_solver.role_name

  policy = jsonencode({
    Version = "2012-10-17"
    Statement = [
      {
        Sid      = "QueueRuns"
        Effect   = "Allow"
        Action   = ["sqs:SendMessage"]
        Resource = aws_sqs_queue.optimizer[0].arn
      },
      {
        Sid      = "ConsumeRuns"
        Effect   = "Allow"
        Action   = ["sqs:ReceiveMessage", "sqs:DeleteMessage", "sqs:GetQueueAttributes"]
        Resource = aws_sqs_queue.optimizer[0].arn
      }
    ]
  })
}
