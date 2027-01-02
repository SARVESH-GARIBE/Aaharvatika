import { useMutation, useQueryClient } from "@tanstack/react-query";

/** A change to one mess: everything cached for it is read again afterwards, whether or not the change succeeded. */
export function useMessMutation<V, R>(messId: string, fn: (v: V) => Promise<R>) {
  const client = useQueryClient();
  return useMutation({ mutationFn: fn, onSettled: () => client.invalidateQueries({ queryKey: ["mess", messId] }) });
}
