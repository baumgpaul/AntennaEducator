# Antenna Simulator - Staging Environment
# AWS Region: eu-west-1 (Ireland)

terraform {
  required_version = ">= 1.0"

  required_providers {
    aws = {
      source  = "hashicorp/aws"
      version = "~> 6.69"
    }
  }

  # Remote state in S3 (created by bootstrap)
  # The bucket name is account-specific and kept out of git (partial config):
  #   terraform init -backend-config=backend.hcl   (see backend.hcl.example)
  backend "s3" {
    key            = "staging/terraform.tfstate"
    region         = "eu-west-1"
    dynamodb_table = "antenna-terraform-locks"
    encrypt        = true
    profile        = "antenna-staging"
  }
}

provider "aws" {
  region  = var.aws_region
  profile = var.aws_profile

  default_tags {
    tags = {
      Project     = "antenna-simulator"
      Environment = "staging"
      ManagedBy   = "terraform"
      Repository  = "github.com/baumgpaul/AntennaEducator"
      CostCenter  = "antenna-edu"
    }
  }
}

# Provider for ACM certificates (must be in us-east-1 for CloudFront)
provider "aws" {
  alias   = "us_east_1"
  region  = "us-east-1"
  profile = var.aws_profile

  default_tags {
    tags = {
      Project     = "antenna-simulator"
      Environment = "staging"
      ManagedBy   = "terraform"
      Repository  = "github.com/baumgpaul/AntennaEducator"
      CostCenter  = "antenna-edu"
    }
  }
}

# ============================================================================
# Data Sources
# ============================================================================

data "aws_caller_identity" "current" {}

# ============================================================================
# Cognito - User Authentication
# ============================================================================

module "cognito" {
  source = "../../modules/cognito"

  environment   = var.environment
  domain_name   = var.domain_name
  domain_suffix = "auth-${data.aws_caller_identity.current.account_id}"

  # MFA disabled for MVP, can be enabled later
  enable_mfa = "OFF"

  tags = {
    Component = "authentication"
  }
}

# ============================================================================
# DynamoDB - Application Database
# ============================================================================

module "dynamodb" {
  source = "../../modules/dynamodb"

  table_name                     = "antenna-simulator-${var.environment}"
  enable_point_in_time_recovery  = true
  enable_streams                 = false  # Enable in Phase 2 for async jobs

  tags = {
    Component = "database"
  }
}

# ============================================================================
# S3 - Data Storage (private)
# ============================================================================

module "s3_data" {
  source = "../../modules/s3-data"

  bucket_name                = "antenna-simulator-data-${var.environment}-${data.aws_caller_identity.current.account_id}"
  allowed_origins            = ["https://${var.domain_name}", "http://localhost:3000"]
  enable_lifecycle           = true
  data_retention_days        = 0  # Keep forever in staging
  enable_intelligent_tiering = false  # Disable for staging (low volume)

  tags = {
    Component = "storage"
  }
}

# ============================================================================
# S3 - Simulation Results (solver/postprocessor output)
# ============================================================================

module "s3_results" {
  source = "../../modules/s3-data"

  bucket_name                = "antenna-simulator-results-${var.environment}"
  allowed_origins            = ["https://${var.domain_name}", "http://localhost:3000"]
  enable_lifecycle           = true
  data_retention_days        = 365  # Auto-delete old simulation results after 1 year
  enable_intelligent_tiering = false  # Disable for staging (low volume)
  # Results are read back by the app (project + submission hydration): no Glacier
  enable_glacier_transition  = false
  # Async job requests/results (backend/solver/jobs.py) are only needed briefly
  # Optimizer runs (backend/optimizer/runs.py): kept 90 days to look at them again
  short_lived_prefixes = { "results/job-" = 7, "results/optrun-" = 90 }

  tags = {
    Component = "storage"
    Purpose   = "simulation-results"
  }
}

# ============================================================================
# S3 - Frontend (static website)
# ============================================================================

module "s3_frontend" {
  source = "../../modules/s3-frontend"

  bucket_name                   = "antenna-simulator-frontend-${var.environment}-${data.aws_caller_identity.current.account_id}"
  cloudfront_distribution_arn   = module.cloudfront.distribution_arn
  allowed_origins               = ["https://${var.domain_name}"]

  tags = {
    Component = "frontend"
  }
}

# ============================================================================
# Route53 - DNS Management
# ============================================================================

module "route53" {
  source = "../../modules/route53"

  domain_name                 = var.domain_name
  environment                 = var.environment

  # Use existing parent zone (nyakyagyawa.com)
  use_existing_zone          = true
  parent_domain_name         = "nyakyagyawa.com"

  cloudfront_domain_name      = module.cloudfront.distribution_domain_name
  cloudfront_hosted_zone_id   = module.cloudfront.distribution_hosted_zone_id
  create_www_subdomain        = false  # Set to true if you want www.antennaeducator.nyakyagyawa.com

  tags = {
    Component = "dns"
  }
}

# ============================================================================
# ACM Certificate - SSL/TLS (us-east-1 for CloudFront)
# ============================================================================

module "acm_certificate" {
  source = "../../modules/acm-certificate"

  providers = {
    aws.us_east_1 = aws.us_east_1
  }

  domain_name               = var.domain_name
  subject_alternative_names = []  # Add ["www.${var.domain_name}"] if needed
  route53_zone_id           = module.route53.zone_id
  environment               = var.environment

  tags = {
    Component = "ssl-certificate"
  }
}

# ============================================================================
# CloudFront - CDN for Frontend
# ============================================================================

module "cloudfront" {
  source = "../../modules/cloudfront"

  environment                       = var.environment
  s3_bucket_name                    = module.s3_frontend.bucket_name
  s3_bucket_regional_domain_name    = module.s3_frontend.bucket_regional_domain_name

  # SSL Certificate - custom domain with ACM
  acm_certificate_arn = module.acm_certificate.certificate_arn
  domain_aliases      = [var.domain_name]  # Add "www.${var.domain_name}" if needed

  price_class = "PriceClass_100"  # North America + Europe (cheapest)

  # API behind CloudFront: same-origin /svc/<service>/* for the SPA
  api_origins = merge({
    projects      = module.lambda_projects.function_url
    preprocessor  = module.lambda_preprocessor.function_url
    solver        = module.lambda_solver.function_url
    postprocessor = module.lambda_postprocessor.function_url
  }, local.fem_function ? { fem = module.lambda_fem[0].function_url } : {})
  api_origin_signing = var.api_origin_signing

  tags = {
    Component = "cdn"
  }

  depends_on = [module.acm_certificate]
}

# Stage B: only this distribution may invoke the Function URLs
locals {
  api_lambda_names = var.api_origin_signing ? merge({
    projects      = module.lambda_projects.function_name
    preprocessor  = module.lambda_preprocessor.function_name
    solver        = module.lambda_solver.function_name
    postprocessor = module.lambda_postprocessor.function_name
  }, local.fem_function ? { fem = module.lambda_fem[0].function_name } : {}) : {}
}

resource "aws_lambda_permission" "cloudfront_invoke_url" {
  for_each               = local.api_lambda_names
  statement_id           = "AllowCloudFrontInvokeFunctionUrl"
  action                 = "lambda:InvokeFunctionUrl"
  function_name          = each.value
  principal              = "cloudfront.amazonaws.com"
  source_arn             = module.cloudfront.distribution_arn
  function_url_auth_type = "AWS_IAM"
}

resource "aws_lambda_permission" "cloudfront_invoke_function" {
  for_each      = local.api_lambda_names
  statement_id  = "AllowCloudFrontInvokeFunction"
  action        = "lambda:InvokeFunction"
  function_name = each.value
  principal     = "cloudfront.amazonaws.com"
  source_arn    = module.cloudfront.distribution_arn
}

# ============================================================================
# ECR - Container Registries
# ============================================================================

module "ecr_projects" {
  source = "../../modules/ecr"

  repository_name = "antenna-simulator-projects-${var.environment}"
  environment     = var.environment

  tags = {
    Component = "backend"
    Service   = "projects"
  }
}

module "ecr_preprocessor" {
  source = "../../modules/ecr"

  repository_name = "antenna-simulator-preprocessor-${var.environment}"
  environment     = var.environment

  tags = {
    Component = "backend"
    Service   = "preprocessor"
  }
}

module "ecr_solver" {
  source = "../../modules/ecr"

  repository_name = "antenna-simulator-solver-${var.environment}"
  environment     = var.environment

  tags = {
    Component = "backend"
    Service   = "solver"
  }
}

module "ecr_postprocessor" {
  source = "../../modules/ecr"

  repository_name = "antenna-simulator-postprocessor-${var.environment}"
  environment     = var.environment

  tags = {
    Component = "backend"
    Service   = "postprocessor"
  }
}

# ============================================================================
# Lambda Functions (container-based)
# ============================================================================

module "lambda_projects" {
  source = "../../modules/lambda"

  function_name = "antenna-simulator-projects-${var.environment}"
  image_uri     = "${module.ecr_projects.repository_url}:latest"
  environment   = var.environment
  region        = var.aws_region

  memory_size                    = 512
  timeout                        = 30
  reserved_concurrent_executions = 10  # CRUD — higher traffic, cheap per call

  environment_variables = {
    USE_DYNAMODB           = "true"
    DYNAMODB_TABLE_NAME    = module.dynamodb.table_name
    DISABLE_AUTH           = "false"  # Enable authentication with Cognito
    USE_COGNITO            = "true"   # Use Cognito JWT validation
    COGNITO_REGION         = var.aws_region
    COGNITO_USER_POOL_ID   = module.cognito.user_pool_id
    COGNITO_CLIENT_ID      = module.cognito.client_id
    # S3 storage for simulation results
    USE_S3                 = "true"
    RESULTS_BUCKET_NAME    = module.s3_results.bucket_name
  }

  dynamodb_table_arns   = [module.dynamodb.table_arn]
  s3_bucket_arns        = [module.s3_results.bucket_arn]
  cognito_user_pool_arn = module.cognito.user_pool_arn # account deletion (/api/auth/me)

  create_function_url    = true
  function_url_auth_type = var.api_origin_signing ? "AWS_IAM" : "NONE"
  cors_allowed_origins   = []  # FastAPI CORSMiddleware handles CORS

  tags = {
    Component = "backend"
    Service   = "projects"
  }
}

module "lambda_preprocessor" {
  source = "../../modules/lambda"

  function_name = "antenna-simulator-preprocessor-${var.environment}"
  image_uri     = "${module.ecr_preprocessor.repository_url}:latest"
  environment   = var.environment
  region        = var.aws_region

  memory_size                    = 512
  timeout                        = 30
  reserved_concurrent_executions = 20 # Mesh generation — a class remeshing at once (see solver)

  environment_variables = {
    USE_COGNITO              = "true"
    COGNITO_USER_POOL_ID     = module.cognito.user_pool_id
    COGNITO_CLIENT_ID        = module.cognito.client_id
    COGNITO_REGION           = var.aws_region
    USE_DYNAMODB             = "true"
    DYNAMODB_TABLE_NAME      = module.dynamodb.table_name
    PREPROCESSOR_CORS_ORIGINS = jsonencode(["*"])
  }

  dynamodb_table_arns = [module.dynamodb.table_arn]

  create_function_url    = true
  function_url_auth_type = var.api_origin_signing ? "AWS_IAM" : "NONE"
  cors_allowed_origins   = []  # FastAPI CORSMiddleware handles CORS

  tags = {
    Component = "backend"
    Service   = "preprocessor"
  }
}

module "lambda_solver" {
  source = "../../modules/lambda"

  function_name = "antenna-simulator-solver-${var.environment}"
  image_uri     = "${module.ecr_solver.repository_url}:latest"
  environment   = var.environment
  region        = var.aws_region

  memory_size                    = 2048
  timeout                        = local.solver_timeout
  # Class-scale caps (solver 40, preprocessor 20, postprocessor 20, projects 10).
  # Reserved concurrency is both a guarantee and a hard cap: above it AWS answers
  # 429 at once (the SPA's compute clients retry with backoff, ~15 s at most).
  # 40 lets a class of ~30-40 students solve at the same time (sweeps go in
  # batches of up to 25 frequencies, 4 batches per user in parallel). The cap
  # stays because it bounds the worst case: 42 x 2 GB around the clock is
  # ~4.8 USD/hour for the solver, ~8.4 USD/hour for all API Lambdas together
  # (was ~2.7). Idle costs nothing. The AWS account is shared (limit 400):
  # keep at least 100 unreserved for the other projects — all caps here add up
  # to 92. Optimizer chunks run from the jobs queue's share (optimizer.tf).
  reserved_concurrent_executions = 40

  environment_variables = {
    USE_COGNITO          = "true"
    COGNITO_USER_POOL_ID = module.cognito.user_pool_id
    COGNITO_CLIENT_ID    = module.cognito.client_id
    COGNITO_REGION       = var.aws_region
    USE_DYNAMODB         = "true"
    DYNAMODB_TABLE_NAME  = module.dynamodb.table_name
    SOLVER_CORS_ORIGINS  = jsonencode(["*"])
    # Async jobs (async_jobs.tf): the solver also stores job requests/results
    ASYNC_JOBS          = var.async_jobs
    JOBS_QUEUE_URL      = var.async_jobs == "lambda" ? aws_sqs_queue.jobs[0].url : ""
    RESULTS_BUCKET_NAME = module.s3_results.bucket_name
    # Optimizer Lab (optimizer.tf)
    ENABLE_OPTIMIZER    = var.enable_optimizer ? "true" : "false"
    OPTIMIZER_QUEUE_URL = var.enable_optimizer && var.async_jobs == "lambda" ? aws_sqs_queue.jobs[0].url : ""
  }

  dynamodb_table_arns = [module.dynamodb.table_arn]
  s3_bucket_arns = (
    var.async_jobs == "lambda" || var.enable_optimizer ? [module.s3_results.bucket_arn] : []
  )

  create_function_url    = true
  function_url_auth_type = var.api_origin_signing ? "AWS_IAM" : "NONE"
  cors_allowed_origins   = []  # FastAPI CORSMiddleware handles CORS

  tags = {
    Component = "backend"
    Service   = "solver"
  }
}

module "lambda_postprocessor" {
  source = "../../modules/lambda"

  function_name = "antenna-simulator-postprocessor-${var.environment}"
  image_uri     = "${module.ecr_postprocessor.repository_url}:latest"
  environment   = var.environment
  region        = var.aws_region

  memory_size                    = 2048
  timeout                        = 300
  reserved_concurrent_executions = 20 # Field computation — a class at once (see solver)

  environment_variables = {
    USE_COGNITO                = "true"
    COGNITO_USER_POOL_ID       = module.cognito.user_pool_id
    COGNITO_CLIENT_ID          = module.cognito.client_id
    COGNITO_REGION             = var.aws_region
    USE_DYNAMODB               = "true"
    DYNAMODB_TABLE_NAME        = module.dynamodb.table_name
    POSTPROCESSOR_LOG_LEVEL    = "INFO"
    POSTPROCESSOR_CORS_ORIGINS = jsonencode(["*"])
  }

  dynamodb_table_arns = [module.dynamodb.table_arn]

  create_function_url    = true
  function_url_auth_type = var.api_origin_signing ? "AWS_IAM" : "NONE"
  cors_allowed_origins   = []  # FastAPI CORSMiddleware handles CORS

  tags = {
    Component = "backend"
    Service   = "postprocessor"
  }
}

# ============================================================================
# API Gateway - Unified API for all services
# ============================================================================

module "api_gateway" {
  source = "../../modules/api-gateway"

  environment = var.environment
  enable_auth = false  # Disable auth for MVP, enable later with Cognito

  # Cognito configuration (for when auth is enabled)
  cognito_user_pool_id = module.cognito.user_pool_id
  cognito_client_id    = module.cognito.client_id
  cognito_issuer_url   = module.cognito.issuer_url

  # Lambda integrations
  lambda_projects_invoke_arn        = module.lambda_projects.invoke_arn
  lambda_projects_function_name     = module.lambda_projects.function_name
  lambda_preprocessor_invoke_arn    = module.lambda_preprocessor.invoke_arn
  lambda_preprocessor_function_name = module.lambda_preprocessor.function_name
  lambda_solver_invoke_arn          = module.lambda_solver.invoke_arn
  lambda_solver_function_name       = module.lambda_solver.function_name
  lambda_postprocessor_invoke_arn   = module.lambda_postprocessor.invoke_arn
  lambda_postprocessor_function_name = module.lambda_postprocessor.function_name

  # CORS configuration
  cors_allowed_origins = [
    "https://${var.domain_name}",
    "https://${module.cloudfront.distribution_domain_name}",  # CloudFront distribution
    "http://localhost:3000",
    "http://localhost:5173",
    "http://localhost:3004"
  ]

  # Throttling (generous limits for staging)
  throttling_burst_limit = 100
  throttling_rate_limit  = 50

  # Logging
  log_retention_days = 7

  # Custom domain (optional - can be added later)
  # custom_domain_name   = "api.${var.domain_name}"
  # acm_certificate_arn  = var.acm_certificate_arn
  # route53_zone_id      = var.route53_zone_id

  tags = {
    Component = "api-gateway"
  }
}

# ============================================================================
# CI/CD — GitHub Actions deploy (OIDC role + deploy config)
# ============================================================================

module "cicd" {
  source = "../../modules/cicd"

  environment    = var.environment
  aws_region     = var.aws_region
  aws_account_id = data.aws_caller_identity.current.account_id

  # GitHub
  github_owner      = "baumgpaul"
  github_repository = "AntennaEducator"

  # Deployment targets
  s3_frontend_bucket         = module.s3_frontend.bucket_name
  cloudfront_distribution_id = module.cloudfront.distribution_id

  # Frontend build config (public client-side identifiers, kept out of git)
  # Deployed only where enabled (aws-build-and-merge.yml skips the others)
  optional_services = local.fem ? ["fem"] : []

  frontend_build_env = {
    # Same-origin API paths through CloudFront (see module "cloudfront")
    VITE_API_BASE_URL          = "/svc/projects"
    VITE_PROJECTS_URL          = "/svc/projects"
    VITE_AUTH_URL              = "/svc/projects"
    VITE_PREPROCESSOR_URL      = "/svc/preprocessor"
    VITE_SOLVER_URL            = "/svc/solver"
    VITE_POSTPROCESSOR_URL     = "/svc/postprocessor"
    VITE_API_BEHIND_CLOUDFRONT = "true"
    VITE_ASYNC_JOBS            = var.async_jobs == "lambda" ? "true" : "false"
    VITE_FEATURE_FEM           = var.enable_fem ? "true" : "false"
    VITE_FEATURE_OPTIMIZER     = var.enable_optimizer ? "true" : "false"
    VITE_FEM_URL               = "/svc/fem"
    # For the post-deploy smoke test (relative URLs are resolved against it)
    SMOKE_BASE_URL = "https://${var.domain_name}"
    VITE_AUTH_PROVIDER        = "cognito"
    VITE_ENABLE_AUTH          = "true"
    VITE_ENABLE_3D_DEBUG      = "false"
    VITE_COGNITO_USER_POOL_ID = module.cognito.user_pool_id
    VITE_COGNITO_CLIENT_ID    = module.cognito.client_id
    VITE_COGNITO_DOMAIN       = "${module.cognito.domain}.auth.${var.aws_region}.amazoncognito.com"
    VITE_COGNITO_REGION       = var.aws_region
  }

  tags = { Component = "cicd" }
}

# ============================================================================
# Cost Protection — Budget & Billing Alarms
# ============================================================================

# Monthly budget with email alerts at 80% and 100%
resource "aws_budgets_budget" "monthly_cost" {
  count = var.alert_email != "" ? 1 : 0

  name         = "antenna-simulator-${var.environment}-monthly"
  budget_type  = "COST"
  limit_amount = "5.00"
  limit_unit   = "USD"
  time_unit    = "MONTHLY"

  cost_filter {
    name   = "TagKeyValue"
    values = ["user:CostCenter$antenna-edu"]
  }

  notification {
    comparison_operator        = "GREATER_THAN"
    threshold                  = 80
    threshold_type             = "PERCENTAGE"
    notification_type          = "ACTUAL"
    subscriber_email_addresses = [var.alert_email]
  }

  notification {
    comparison_operator        = "GREATER_THAN"
    threshold                  = 100
    threshold_type             = "PERCENTAGE"
    notification_type          = "ACTUAL"
    subscriber_email_addresses = [var.alert_email]
  }
}

# SNS topic for operational alerts
resource "aws_sns_topic" "alerts" {
  count = var.alert_email != "" ? 1 : 0
  name  = "antenna-simulator-${var.environment}-alerts"
}

resource "aws_sns_topic_subscription" "email" {
  count     = var.alert_email != "" ? 1 : 0
  topic_arn = aws_sns_topic.alerts[0].arn
  protocol  = "email"
  endpoint  = var.alert_email
}

# CloudWatch alarm: Lambda total invocations > 10,000/day
resource "aws_cloudwatch_metric_alarm" "lambda_invocations" {
  count = var.alert_email != "" ? 1 : 0

  alarm_name          = "antenna-simulator-${var.environment}-lambda-invocations-high"
  comparison_operator = "GreaterThanThreshold"
  evaluation_periods  = 1
  threshold           = 10000
  alarm_description   = "Lambda invocations exceeded 10,000 in 24h — possible abuse"
  treat_missing_data  = "notBreaching"

  metric_query {
    id          = "total"
    expression  = "SUM(METRICS())"
    label       = "Total Lambda Invocations"
    return_data = true
  }

  metric_query {
    id = "projects"
    metric {
      metric_name = "Invocations"
      namespace   = "AWS/Lambda"
      period      = 86400
      stat        = "Sum"
      dimensions = {
        FunctionName = module.lambda_projects.function_name
      }
    }
  }

  metric_query {
    id = "preprocessor"
    metric {
      metric_name = "Invocations"
      namespace   = "AWS/Lambda"
      period      = 86400
      stat        = "Sum"
      dimensions = {
        FunctionName = module.lambda_preprocessor.function_name
      }
    }
  }

  metric_query {
    id = "solver"
    metric {
      metric_name = "Invocations"
      namespace   = "AWS/Lambda"
      period      = 86400
      stat        = "Sum"
      dimensions = {
        FunctionName = module.lambda_solver.function_name
      }
    }
  }

  metric_query {
    id = "postprocessor"
    metric {
      metric_name = "Invocations"
      namespace   = "AWS/Lambda"
      period      = 86400
      stat        = "Sum"
      dimensions = {
        FunctionName = module.lambda_postprocessor.function_name
      }
    }
  }

  alarm_actions = [aws_sns_topic.alerts[0].arn]
  ok_actions    = [aws_sns_topic.alerts[0].arn]
}
