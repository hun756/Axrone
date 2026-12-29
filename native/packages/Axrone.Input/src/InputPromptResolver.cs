namespace Axrone.Input;

/// <summary>Device family used to resolve live control prompts and glyphs.</summary>
public enum InputDeviceFamily : byte
{
    Keyboard = 0,
    Xbox = 1,
    PlayStation = 2,
    Switch = 3,
    Touch = 4,
}

/// <summary>Resolved display label and icon key for a control path.</summary>
public readonly record struct InputPromptGlyph(
    InputDeviceFamily Device,
    string ControlPath,
    string Label,
    string Icon);

/// <summary>
/// Resolves human-readable labels and icon keys for input control paths
/// tailored to the player's currently active device family.
/// </summary>
public static class InputPromptResolver
{
#pragma warning disable CA1308 // Icon asset keys are intentionally lowercase.
    public static InputPromptGlyph Resolve(string controlPath, InputDeviceFamily device = InputDeviceFamily.Keyboard)
    {
        ArgumentNullException.ThrowIfNull(controlPath);

        if (controlPath.StartsWith("keyboard/", StringComparison.Ordinal))
        {
            string code = controlPath["keyboard/".Length..];
            string label = code switch
            {
                "Space" => "Space",
                "Enter" => "Enter",
                "Escape" => "Esc",
                "ShiftLeft" or "ShiftRight" => "Shift",
                "ControlLeft" or "ControlRight" => "Ctrl",
                "AltLeft" or "AltRight" => "Alt",
                _ => code.StartsWith("Key", StringComparison.Ordinal) ? code[3..] : code,
            };
            return new InputPromptGlyph(InputDeviceFamily.Keyboard, controlPath, label, $"key_{code.ToLowerInvariant()}");
        }

        if (controlPath.StartsWith("mouse/button/", StringComparison.Ordinal))
        {
            string btn = controlPath["mouse/button/".Length..];
            string label = btn switch { "0" => "LMB", "2" => "RMB", _ => $"M{btn}" };
            return new InputPromptGlyph(InputDeviceFamily.Keyboard, controlPath, label, $"mouse_{btn}");
        }

        if (controlPath.StartsWith("gamepad/", StringComparison.Ordinal))
        {
            int lastSlash = controlPath.LastIndexOf('/');
            string semantic = lastSlash >= 0 ? controlPath[(lastSlash + 1)..] : controlPath;
            InputDeviceFamily family = device is InputDeviceFamily.PlayStation or InputDeviceFamily.Switch
                ? device
                : InputDeviceFamily.Xbox;

            return (semantic, family) switch
            {
                ("south", InputDeviceFamily.Xbox) => new(family, controlPath, "A", "xbox_a"),
                ("south", InputDeviceFamily.PlayStation) => new(family, controlPath, "Cross", "ps_cross"),
                ("south", InputDeviceFamily.Switch) => new(family, controlPath, "B", "switch_b"),
                ("east", InputDeviceFamily.Xbox) => new(family, controlPath, "B", "xbox_b"),
                ("east", InputDeviceFamily.PlayStation) => new(family, controlPath, "Circle", "ps_circle"),
                ("east", InputDeviceFamily.Switch) => new(family, controlPath, "A", "switch_a"),
                ("west", InputDeviceFamily.Xbox) => new(family, controlPath, "X", "xbox_x"),
                ("west", InputDeviceFamily.PlayStation) => new(family, controlPath, "Square", "ps_square"),
                ("west", InputDeviceFamily.Switch) => new(family, controlPath, "Y", "switch_y"),
                ("north", InputDeviceFamily.Xbox) => new(family, controlPath, "Y", "xbox_y"),
                ("north", InputDeviceFamily.PlayStation) => new(family, controlPath, "Triangle", "ps_triangle"),
                ("north", InputDeviceFamily.Switch) => new(family, controlPath, "X", "switch_x"),
                _ => new(family, controlPath, semantic, $"{family.ToString().ToLowerInvariant()}_{semantic.Replace('-', '_')}"),
            };
        }

        return new InputPromptGlyph(device, controlPath, controlPath, "input_unknown");
    }
#pragma warning restore CA1308
}
