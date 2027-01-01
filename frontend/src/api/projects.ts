import { projectsClient } from './client';
import type { Project } from '@/types/models';
import { packResults, unpackResults } from '@/utils/packedResults';

/** Project as sent: large results come compressed in a field of their own. */
type ProjectResponse = Project & { simulation_results_packed?: string | null };

const ACCEPT_PACKED = { params: { packed: true } };

async function unpackProject(data: ProjectResponse): Promise<Project> {
  const { simulation_results_packed: packed, ...project } = data;
  return packed ? { ...project, simulation_results: await unpackResults(packed) } : project;
}

/**
 * Projects API - CRUD operations for projects
 */

export interface CreateProjectRequest {
  name: string;
  kind?: 'peec' | 'fem';
  description?: string;
  design_state?: Record<string, unknown>;
  simulation_config?: Record<string, unknown>;
  simulation_results?: Record<string, unknown>;
  ui_state?: Record<string, unknown>;
  folder_id?: string | null;
}

export interface UpdateProjectRequest {
  name?: string;
  description?: string;
  design_state?: Record<string, unknown>;
  simulation_config?: Record<string, unknown>;
  simulation_results?: Record<string, unknown>;
  ui_state?: Record<string, unknown>;
  folder_id?: string | null;
}

/**
 * Get all projects for the current user
 */
export async function getProjects(): Promise<Project[]> {
  const response = await projectsClient.get<Project[]>('/api/projects');
  return response.data;
}

/**
 * Get a single project by ID
 */
export async function getProject(id: string | number): Promise<Project> {
  const response = await projectsClient.get<ProjectResponse>(`/api/projects/${id}`, ACCEPT_PACKED);
  return unpackProject(response.data);
}

/**
 * Create a new project
 */
export async function createProject(data: CreateProjectRequest): Promise<Project> {
  const response = await projectsClient.post<Project>('/api/projects', data);
  return response.data;
}

/**
 * Update an existing project
 */
export async function updateProject(id: string | number, data: UpdateProjectRequest): Promise<Project> {
  const packed = await packResults(data.simulation_results);
  if (!packed) {
    const response = await projectsClient.put<ProjectResponse>(`/api/projects/${id}`, data, ACCEPT_PACKED);
    return unpackProject(response.data);
  }
  const { simulation_results, ...rest } = data;
  const response = await projectsClient.put<Project>(`/api/projects/${id}`, {
    ...rest,
    simulation_results_packed: packed,
  });
  // The answer leaves large results out: they are the ones just sent
  return { ...response.data, simulation_results };
}

/**
 * Delete a project
 */
export async function deleteProject(id: string | number): Promise<void> {
  await projectsClient.delete(`/api/projects/${id}`);
}

/**
 * Duplicate a project
 * Note: Backend endpoint may need to be implemented if not available
 */
export async function duplicateProject(id: string | number): Promise<Project> {
  const response = await projectsClient.post<Project>(`/api/projects/${id}/duplicate`);
  return response.data;
}
