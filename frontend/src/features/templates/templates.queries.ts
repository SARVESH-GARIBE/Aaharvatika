import type { SaveTemplateRequest, TemplateResponse } from "@aaharvatika/shared";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  archiveTemplate,
  createTemplate,
  getTemplate,
  listActiveMealTypes,
  listTemplates,
  restoreTemplate,
  saveTemplate,
  type CreateTemplateBody,
} from "./templates.api";

/**
 * Every key starts with the mess id, so one mess's templates can never be served for another, and
 * leaving a mess drops everything cached for it (see MesswalaLayout).
 */
export const templateKeys = {
  all: (messId: string) => ["mess", messId, "templates"] as const,
  lists: (messId: string) => ["mess", messId, "templates", "list"] as const,
  list: (messId: string, includeArchived: boolean) => ["mess", messId, "templates", "list", { includeArchived }] as const,
  detail: (messId: string, templateId: string) => ["mess", messId, "templates", "detail", templateId] as const,
  mealTypes: (messId: string) => ["mess", messId, "meal-types", "active"] as const,
};

export function useTemplates(messId: string, includeArchived: boolean, enabled = true) {
  return useQuery({
    queryKey: templateKeys.list(messId, includeArchived),
    queryFn: ({ signal }) => listTemplates(messId, includeArchived, signal),
    enabled,
  });
}

export function useTemplate(messId: string, templateId: string, enabled = true) {
  return useQuery({
    queryKey: templateKeys.detail(messId, templateId),
    queryFn: ({ signal }) => getTemplate(messId, templateId, signal),
    enabled,
  });
}

export function useActiveMealTypes(messId: string, enabled = true) {
  return useQuery({
    queryKey: templateKeys.mealTypes(messId),
    queryFn: ({ signal }) => listActiveMealTypes(messId, signal),
    enabled,
  });
}

export function useTemplateActions(messId: string) {
  const client = useQueryClient();
  /** Show the server's answer at once, and refresh every list that may now look different. */
  const done = (template: TemplateResponse) => {
    client.setQueryData(templateKeys.detail(messId, template.id), template);
    void client.invalidateQueries({ queryKey: templateKeys.lists(messId) });
  };
  return {
    create: useMutation({ mutationFn: (body: CreateTemplateBody) => createTemplate(messId, body), onSuccess: done }),
    save: useMutation({
      mutationFn: ({ templateId, body }: { templateId: string; body: SaveTemplateRequest }) => saveTemplate(messId, templateId, body),
      onSuccess: done,
    }),
    archive: useMutation({
      mutationFn: (templateId: string) => archiveTemplate(messId, templateId),
      // Archiving the default clears it on the server; other templates' "default" marks may change too.
      onSuccess: (template) => {
        done(template);
        void client.invalidateQueries({ queryKey: templateKeys.all(messId) });
      },
    }),
    restore: useMutation({ mutationFn: (templateId: string) => restoreTemplate(messId, templateId), onSuccess: done }),
  };
}
